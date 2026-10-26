import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";
import type { ModuleKey, PermissionKey } from "@/lib/catalog";
import type { Branch, Prisma, PrismaClient, Shift, User } from "@/generated/prisma/client";
import type { AppSession } from "@/lib/auth/types";
import { outstandingNotices } from "@/lib/consent/record";
import { accessState, isPaused } from "@/lib/billing/pricing";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(val?: string | null): boolean {
  return Boolean(val && UUID_REGEX.test(val));
}

export interface ApiAuthSuccess {
  ok: true;
  user: {
    id: string;
    authUserId: string | null;
    email: string | null;
    displayName: string;
    isPlatformAdmin: boolean;
  };
  tenantId: string;
  role: { key: string; name: string };
  isOwner: boolean;
  tenant: {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    plan: string;
  };
  membership: {
    id: string;
    tenantId: string;
    userId: string;
    roleId: string;
    status?: string;
    createdAt?: Date;
    bloodGroup?: string | null;
    role: { key: string; name: string };
    employeeCode: string | null;
    branchId: string | null;
    shiftId: string | null;
    departmentId: string | null;
    designationId: string | null;
    canCheckInAtAnyBranch: boolean;
    permissions: ReadonlySet<PermissionKey>;
    tenant: {
      id: string;
      slug: string;
      name: string;
      timezone: string;
      plan: string;
    };
    user: {
      id: string;
      authUserId: string | null;
      email: string | null;
      displayName: string;
    };
    branch?: Branch | null;
    shift?: Shift | null;
  };
  db: PrismaClient;
  /**
   * The same session shape the web uses, so routes can apply the web's own
   * rules (lib/authz/scope.ts, approvals.ts, flags.ts) instead of copies.
   */
  session: AppSession;
}

export interface ApiAuthFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

export type ApiAuthResult = ApiAuthSuccess | ApiAuthFailure;

export interface ApiAuthOptions {
  requiredRole?: string[];
  requiredPermission?: PermissionKey;
  requireTenant?: boolean;
  /**
   * The module (and feature) this route belongs to. Checked exactly as the
   * web's checkAccess does: module on, feature built and on, permission held.
   */
  module?: ModuleKey;
  feature?: string;
  /** For the few routes a paused company still needs (paying, mainly). */
  allowPaused?: boolean;
  /** For the consent routes themselves, which must work before consent is given. */
  allowConsentPending?: boolean;
}

/**
 * Validates bearer tokens and resolves user and tenant membership server-side.
 * Never trusts client headers (x-user-id, x-user-email, x-tenant-id) without verified token proof.
 * Never falls back to default tenant UUIDs.
 */
export async function resolveApiAuth(
  req: NextRequest,
  options?: ApiAuthOptions
): Promise<ApiAuthResult> {
  const db = getDb();

  // 1. Extract Bearer Token or Cookie
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
  let bearerToken: string | null = null;
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    bearerToken = authHeader.slice(7).trim();
  }

  let authUser: { id: string; email?: string | null } | null = null;

  // Test environment bypass: allow test-token:<userIdOrEmail> for fast, deterministic unit/integration testing
  if (process.env.NODE_ENV === "test" && bearerToken && bearerToken.startsWith("test-token:")) {
    const ident = bearerToken.replace("test-token:", "");
    let u: { authUserId: string | null; email: string | null } | null = null;
    if (isUuid(ident)) {
      u = await db.user.findUnique({ where: { id: ident } });
    } else {
      u = await db.user.findFirst({ where: { email: { equals: ident, mode: "insensitive" } } });
    }
    // Read-only: a test user must already be linked (tests set authUserId on
    // the users they create). Never write to a user row from here — tests can
    // run against a real database.
    if (u?.authUserId) {
      authUser = { id: u.authUserId, email: u.email };
    }
  }


  // Supabase Auth verification
  if (!authUser && bearerToken) {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (supabaseUrl && supabaseAnonKey) {
      const supabase = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await supabase.auth.getUser(bearerToken);
      if (!error && data.user) {
        authUser = { id: data.user.id, email: data.user.email };
      }
    }
  }

  // Web cookie fallback if no bearer token
  if (!authUser && !bearerToken) {
    try {
      const serverClient = await createSupabaseServerClient();
      if (serverClient) {
        const { data, error } = await serverClient.auth.getUser();
        if (!error && data.user) {
          authUser = { id: data.user.id, email: data.user.email };
        }
      }
    } catch {}
  }

  if (!authUser) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      error: "Authentication required. Please provide a valid session Bearer token.",
    };
  }

  // 2. Resolve User Record in DB by immutable, authoritative Supabase Auth ID
  // Never fall back to email or silently link identities on regular API requests.
  const dbUser = await db.user.findUnique({
    where: { authUserId: authUser.id },
  });

  if (!dbUser || dbUser.status !== "ACTIVE") {
    return {
      ok: false,
      status: 401,
      code: "USER_INACTIVE",
      error: "User account inactive, suspended, or not found.",
    };
  }

  // 3. Resolve Tenant & Membership
  const rawTenantId = req.headers.get("x-tenant-id") || req.nextUrl.searchParams.get("tenantId");

  if (rawTenantId) {
    if (!isUuid(rawTenantId)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_TENANT_ID",
        error: "Tenant identifier must be a valid UUID format.",
      };
    }

    const membership = await db.tenantMembership.findFirst({
      where: {
        userId: dbUser.id,
        tenantId: rawTenantId,
        status: "ACTIVE",
        tenant: { status: "ACTIVE" },
      },
      include: {
        tenant: true,
        role: { include: { permissions: { include: { permission: true } } } },
        branch: true,
        shift: true,
        user: true,
      },
    });

    if (!membership) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_TENANT_ACCESS",
        error: "Access denied. You do not have an active membership in this tenant workspace.",
      };
    }

    return checkPermissionsAndReturn(dbUser, membership, db, options);
  }

  // If no tenant specified, resolve user's primary active membership
  const membership = await db.tenantMembership.findFirst({
    where: {
      userId: dbUser.id,
      status: "ACTIVE",
      tenant: { status: "ACTIVE" },
    },
    include: {
      tenant: true,
      role: { include: { permissions: { include: { permission: true } } } },
      branch: true,
      shift: true,
      user: true,
    },
    orderBy: { createdAt: "asc" },
  });

  if (!membership) {
    if (options?.requireTenant === false) {
      return {
        ok: true,
        user: {
          id: dbUser.id,
          authUserId: dbUser.authUserId,
          email: dbUser.email,
          displayName: dbUser.displayName,
          isPlatformAdmin: dbUser.isPlatformAdmin,
        },
        tenantId: "",
        role: { key: "NONE", name: "None" },
        isOwner: false,
        // No company yet: only routes that pass requireTenant:false get here,
        // and they must not read these.
        tenant: null as unknown as ApiAuthSuccess["tenant"],
        membership: null as unknown as ApiAuthSuccess["membership"],
        session: null as unknown as AppSession,
        db,
      };
    }
    return {
      ok: false,
      status: 403,
      code: "NO_ACTIVE_MEMBERSHIP",
      error: "No active workspace membership found for this account.",
    };
  }

  return checkPermissionsAndReturn(dbUser, membership, db, options);
}

type ResolvedMembership = Prisma.TenantMembershipGetPayload<{
  include: {
    tenant: true;
    role: { include: { permissions: { include: { permission: true } } } };
    branch: true;
    shift: true;
    user: true;
  };
}>;

async function checkPermissionsAndReturn(
  user: User,
  membership: ResolvedMembership,
  db: PrismaClient,
  options?: ApiAuthOptions
): Promise<ApiAuthResult> {
  // Only the Owner stands above every check. Super Admin gets what its role
  // template grants, exactly as on the web — never payroll by default.
  const isOwner = membership.role?.key === "OWNER";
  const permissions = new Set<PermissionKey>(
    membership.role?.permissions?.map((rp) => rp.permission?.key as PermissionKey) ?? []
  );

  const session: AppSession = {
    user: {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      isPlatformAdmin: user.isPlatformAdmin,
    },
    tenant: {
      id: membership.tenant.id,
      slug: membership.tenant.slug,
      name: membership.tenant.name,
      timezone: membership.tenant.timezone,
      plan: membership.tenant.plan,
      trialEndsAt: membership.tenant.trialEndsAt,
      selfSignup: membership.tenant.selfSignup,
      ownerEmailVerifiedAt: membership.tenant.ownerEmailVerifiedAt,
      paidUntil: membership.tenant.paidUntil,
    },
    membership: {
      id: membership.id,
      roleKey: membership.role?.key ?? "EMPLOYEE",
      roleName: membership.role?.name ?? "Employee",
      employeeCode: membership.employeeCode,
    },
    permissions,
    source: "supabase",
  };

  // The same gates requireSession applies on the web (lib/authz/guard.ts).
  // DPDP Act s.6: no processing until this person has consented to the
  // current notice.
  if (!options?.allowConsentPending && (await outstandingNotices(session)).length > 0) {
    return {
      ok: false,
      status: 403,
      code: "CONSENT_REQUIRED",
      error: "Please read and accept the current notice before continuing.",
    };
  }
  // A trial that has run out, or a paid period past its grace, pauses the company.
  if (!options?.allowPaused && isPaused(accessState(session.tenant, new Date()))) {
    return {
      ok: false,
      status: 403,
      code: "WORKSPACE_PAUSED",
      error: "This company's access is paused. The owner can renew it from the subscription page.",
    };
  }

  if (options?.requiredRole && options.requiredRole.length > 0) {
    const roleKey = membership.role?.key;
    if (!isOwner && (!roleKey || !options.requiredRole.includes(roleKey))) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "Insufficient permissions for this operation.",
      };
    }
  }

  if (options?.module) {
    const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
    const decision = evaluateAccess({
      session,
      entitlements,
      module: options.module,
      feature: options.feature,
      permission: options.requiredPermission,
    });
    if (!decision.allowed) {
      return {
        ok: false,
        status: 403,
        code: decision.reason === "missing-permission" ? "FORBIDDEN" : "MODULE_UNAVAILABLE",
        error: decision.message ?? "You don't have access to this.",
      };
    }
  } else if (options?.requiredPermission) {
    if (!isOwner && !permissions.has(options.requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "You don't have permission to do this.",
      };
    }
  }

  return {
    session,
    ok: true,
    user: {
      id: user.id,
      authUserId: user.authUserId,
      email: user.email,
      displayName: user.displayName,
      isPlatformAdmin: user.isPlatformAdmin,
    },
    tenantId: membership.tenant.id,
    role: {
      key: membership.role?.key || "EMPLOYEE",
      name: membership.role?.name || "Employee",
    },
    isOwner,
    tenant: {
      id: membership.tenant.id,
      slug: membership.tenant.slug,
      name: membership.tenant.name,
      timezone: membership.tenant.timezone,
      plan: membership.tenant.plan,
    },
    membership: {
      id: membership.id,
      tenantId: membership.tenantId,
      userId: membership.userId,
      roleId: membership.roleId,
      role: {
        key: membership.role?.key || "EMPLOYEE",
        name: membership.role?.name || "Employee",
      },
      status: membership.status,
      createdAt: membership.createdAt,
      bloodGroup: membership.bloodGroup,
      employeeCode: membership.employeeCode,
      branchId: membership.branchId,
      shiftId: membership.shiftId,
      departmentId: membership.departmentId,
      designationId: membership.designationId,
      canCheckInAtAnyBranch: membership.canCheckInAtAnyBranch,
      permissions,
      tenant: membership.tenant,
      user: membership.user,
      branch: membership.branch,
      shift: membership.shift,
    },
    db,
  };
}

export function apiAuthError(res: ApiAuthFailure): NextResponse {
  return NextResponse.json(
    { ok: false, code: res.code, error: res.error },
    { status: res.status }
  );
}
