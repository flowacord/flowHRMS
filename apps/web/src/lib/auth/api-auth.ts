import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";
import type { PermissionKey } from "@/lib/catalog";
import type { PrismaClient } from "@/generated/prisma/client";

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
    branch?: any;
    shift?: any;
  };
  db: PrismaClient;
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
    if (isUuid(ident)) {
      const u = await db.user.findUnique({ where: { id: ident } });
      if (u) authUser = { id: u.authUserId || u.id, email: u.email };
    } else {
      const u = await db.user.findFirst({ where: { email: { equals: ident, mode: "insensitive" } } });
      if (u) authUser = { id: u.authUserId || u.id, email: u.email };
    }
  }

  // Non-production demo token bypass
  if (!authUser && process.env.NODE_ENV !== "production" && bearerToken) {
    if (bearerToken === "demo-token-admin") {
      const u = await db.user.findFirst({ where: { email: "admin@flowacord.com" } });
      if (u) authUser = { id: u.authUserId || u.id, email: u.email };
    } else if (bearerToken === "demo-token-employee") {
      const u = await db.user.findFirst({ where: { email: "ramesh.kumar@flowacord.com" } });
      if (u) authUser = { id: u.authUserId || u.id, email: u.email };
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

  // 2. Resolve User Record in DB
  const dbUser = await db.user.findFirst({
    where: {
      OR: [
        { authUserId: authUser.id },
        ...(authUser.email ? [{ email: { equals: authUser.email, mode: "insensitive" as const } }] : []),
      ],
    },
  });

  if (!dbUser || dbUser.status !== "ACTIVE") {
    return {
      ok: false,
      status: 401,
      code: "USER_INACTIVE",
      error: "User account inactive, suspended, or not found.",
    };
  }

  // Link authUserId if missing
  if (!dbUser.authUserId && authUser.id) {
    await db.user.update({
      where: { id: dbUser.id },
      data: { authUserId: authUser.id },
    }).catch(() => null);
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
        tenant: null as any,
        membership: null as any,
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

function checkPermissionsAndReturn(
  user: any,
  membership: any,
  db: PrismaClient,
  options?: ApiAuthOptions
): ApiAuthResult {
  const isOwner = membership.role?.key === "OWNER" || membership.role?.key === "SUPER_ADMIN";
  const permissions = new Set<PermissionKey>(
    membership.role?.permissions?.map((rp: any) => rp.permission?.key as PermissionKey) ?? []
  );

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

  if (options?.requiredPermission) {
    if (!isOwner && !permissions.has(options.requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: `Requires permission: ${options.requiredPermission}`,
      };
    }
  }

  return {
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
