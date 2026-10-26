import { NextRequest, NextResponse } from "next/server";
import {
  MODULES,
  FEATURES,
  isFeatureBuilt,
  isModuleBuilt,
  type ModuleKey,
} from "@/lib/catalog";
import { recordAuditEvent } from "@/lib/audit";
import { loadEntitlements } from "@/lib/authz/entitlements";
import {
  dependentModules,
  disableImpact,
  missingRequirements,
  type EnabledMap,
} from "@/lib/modules/impact";

export const dynamic = "force-dynamic";

/**
 * Helper to resolve tenant and actor user from incoming request
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

/** Same guard as the web's Module Management (admin/modules/page.tsx, lib/modules/actions.ts). */
const GUARD = { module: "EMPLOYEES", requiredPermission: "modules.manage" } as const;

function isModuleKey(v: unknown): v is ModuleKey {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(MODULES, v);
}

/**
 * Mobile Module Management API (GET /api/v1/modules)
 * Returns live database-backed module entitlements and granular feature toggles.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

    // Fetch tenant module settings & feature settings in parallel
    const [dbModules, tenantModuleSettings, tenantFeatureSettings] = await Promise.all([
      db.module.findMany({
        include: {
          features: true,
        },
        orderBy: { sortOrder: "asc" },
      }),
      db.tenantModuleSetting.findMany({
        where: { tenantId },
        include: { module: true },
      }),
      db.tenantFeatureSetting.findMany({
        where: { tenantId },
      }),
    ]);

    const moduleSettingMap = new Map(
      tenantModuleSettings.map((s) => [s.module.key.toUpperCase(), s])
    );
    const featureSettingMap = new Map(tenantFeatureSettings.map((f) => [f.featureId, f.enabled]));

    const modulesList = dbModules
      .filter((m) => isModuleBuilt(m.key))
      .map((m) => {
        const key = m.key.toUpperCase();
        const catalogDef = MODULES[key as ModuleKey];
        const isCore = m.category === "CORE" || key === "EMPLOYEES";
        const setting = moduleSettingMap.get(key);

        // As evaluateAccess reads it (lib/authz/flags.ts): CORE always on,
        // anything else only when the company's setting says so.
        const enabled = isCore || setting?.enabled === true;

        // Only switches something reads (catalog `built`).
        const featureControls = m.features
          .filter((f) => isFeatureBuilt(key, f.key))
          .map((f) => ({
            id: f.id,
            key: f.key,
            label: f.name,
            enabled: featureSettingMap.get(f.id) ?? f.defaultEnabled,
          }));

        return {
          id: key.toLowerCase(),
          key: key,
          name: catalogDef?.name ?? m.name,
          description: catalogDef?.description ?? m.description ?? "",
          desc: catalogDef?.description ?? m.description ?? "",
          category: m.category,
          enabled,
          isCore,
          locked: isCore,
          allowedByPlatform: setting ? setting.allowedByPlatform : true,
          sortOrder: m.sortOrder,
          featureControls,
        };
      });

    return NextResponse.json({
      ok: true,
      data: modulesList,
    });
  } catch (err: unknown) {
    console.error("[api/v1/modules GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load modules. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Mobile Module Management API (PATCH /api/v1/modules)
 * Supports toggling both full modules and granular feature switches, with
 * the checks of setModuleEnabledAction / setFeatureEnabledAction.
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const body = await req.json().catch(() => ({}));
    const { key, featureKey, moduleKey, reason } = body;
    if (typeof body.enabled !== "boolean") {
      return NextResponse.json({ ok: false, error: "Say whether to turn it on or off." }, { status: 400 });
    }
    const enabled: boolean = body.enabled;

    // 1. Feature Switch Toggle
    if (featureKey) {
      const wantedModule = typeof moduleKey === "string" ? moduleKey.toUpperCase() : null;
      const def = FEATURES.find(
        (f) => f.key === featureKey && (!wantedModule || f.module === wantedModule)
      );
      // A switch no code reads is refused, as on the web.
      if (!def || !isFeatureBuilt(def.module, def.key)) {
        return NextResponse.json(
          { ok: false, error: "That feature isn't built yet, so there is nothing to switch." },
          { status: 404 }
        );
      }

      const moduleRecord = await db.module.findUnique({ where: { key: def.module } });
      if (!moduleRecord) {
        return NextResponse.json({ ok: false, error: "That module is not available." }, { status: 404 });
      }
      const feature = await db.feature.findUnique({
        where: { moduleId_key: { moduleId: moduleRecord.id, key: def.key } },
      });
      if (!feature) {
        return NextResponse.json({ ok: false, error: "That feature is not available." }, { status: 404 });
      }

      // The leaderboard's publish gate (lib/modules/actions.ts).
      if (def.module === "PERFORMANCE" && def.key === "leaderboard" && enabled) {
        const { getPolicy } = await import("@/lib/policies");
        const scoring = await getPolicy(tenantId, "performance");
        if (scoring == null) {
          return NextResponse.json(
            {
              ok: false,
              error:
                "Publish the scoring rules first (Settings → Performance scoring). A leaderboard needs published rules everyone can read.",
            },
            { status: 409 }
          );
        }
      }

      const existing = await db.tenantFeatureSetting.findUnique({
        where: { tenantId_featureId: { tenantId, featureId: feature.id } },
      });
      const before = existing ? existing.enabled : feature.defaultEnabled;

      await db.tenantFeatureSetting.upsert({
        where: {
          tenantId_featureId: {
            tenantId,
            featureId: feature.id,
          },
        },
        update: {
          enabled,
          updatedById: session.user.id,
        },
        create: {
          tenantId,
          featureId: feature.id,
          enabled,
          updatedById: session.user.id,
        },
      });

      await recordAuditEvent(session, {
        action: enabled ? "feature.enabled" : "feature.disabled",
        entityType: "feature",
        entityId: feature.id,
        before: { enabled: before },
        after: { enabled },
        metadata: { moduleKey: def.module, featureKey: def.key },
      });

      return NextResponse.json({
        ok: true,
        message: `Feature "${feature.name}" ${enabled ? "enabled" : "disabled"}.`,
        feature: { key: def.key, enabled },
      });
    }

    // 2. Module Toggle
    const upperKey = typeof key === "string" ? key.toUpperCase() : "";
    if (!isModuleKey(upperKey)) {
      return NextResponse.json(
        { ok: false, error: "Module key is required." },
        { status: 400 }
      );
    }
    const moduleDef = MODULES[upperKey];

    // Core immutability protection
    if (upperKey === "EMPLOYEES" || moduleDef.category === "CORE") {
      return NextResponse.json(
        { ok: false, error: `${moduleDef.name} is a core capability and is always on.` },
        { status: 422 }
      );
    }
    if (enabled && !isModuleBuilt(upperKey)) {
      return NextResponse.json(
        { ok: false, error: `${moduleDef.name} isn't built yet, so there is nothing to switch on.` },
        { status: 422 }
      );
    }
    if (enabled && moduleDef.category === "OPTIONAL") {
      return NextResponse.json(
        { ok: false, error: "Optional modules are enabled by your FlowHRMS contact once their rules are approved." },
        { status: 403 }
      );
    }

    const moduleRecord = await db.module.findUnique({ where: { key: upperKey } });
    if (!moduleRecord) {
      return NextResponse.json(
        { ok: false, error: "That module is not available." },
        { status: 404 }
      );
    }

    const entitlements = await loadEntitlements(tenantId, session.user.id);
    const enabledMap = entitlements.modules as EnabledMap;

    if (enabled) {
      // Flowacord decides what is in a company's plan; the company switches only within it.
      const setting = await db.tenantModuleSetting.findFirst({
        where: { tenantId, moduleId: moduleRecord.id },
        select: { allowedByPlatform: true },
      });
      if (setting && !setting.allowedByPlatform) {
        return NextResponse.json(
          { ok: false, error: `${moduleDef.name} isn't included in your plan. Write to help@flowacord.com to add it.` },
          { status: 403 }
        );
      }
      const missing = missingRequirements(enabledMap, upperKey);
      if (missing.length > 0) {
        const names = missing.map((m) => MODULES[m].name).join(" or ");
        return NextResponse.json(
          { ok: false, error: `${moduleDef.name} needs ${names} to be on.` },
          { status: 422 }
        );
      }
    } else {
      // Turning off: never under an active module that depends on it.
      const dependents = dependentModules(enabledMap, upperKey);
      if (dependents.length > 0) {
        const names = dependents.map((d) => MODULES[d].name).join(", ");
        return NextResponse.json(
          { ok: false, error: `${moduleDef.name} can't be turned off while ${names} depend on it. Turn those off first.` },
          { status: 422 }
        );
      }
    }

    const before = enabledMap[upperKey] === true;
    if (before === enabled) {
      return NextResponse.json({
        ok: true,
        message: `${moduleDef.name} is already ${enabled ? "enabled" : "disabled"}.`,
        module: { key: upperKey, enabled },
      });
    }

    const counts = await db.tenantMembership.count({ where: { tenantId, status: "ACTIVE" } });

    await db.tenantModuleSetting.upsert({
      where: {
        tenantId_moduleId: {
          tenantId,
          moduleId: moduleRecord.id,
        },
      },
      update: {
        enabled,
        updatedById: session.user.id,
      },
      create: {
        tenantId,
        moduleId: moduleRecord.id,
        enabled,
        updatedById: session.user.id,
      },
    });

    const reasonText =
      typeof reason === "string" && reason.trim()
        ? reason.trim().slice(0, 500)
        : enabled
          ? undefined
          : "Turned off from the mobile app";

    await recordAuditEvent(session, {
      action: enabled ? "module.enabled" : "module.disabled",
      entityType: "module",
      entityId: moduleRecord.id,
      reason: reasonText,
      before: { enabled: before },
      after: { enabled },
      metadata: {
        moduleKey: upperKey,
        affectedEmployees: counts,
        impact: enabled
          ? undefined
          : disableImpact(enabledMap, upperKey, { employees: counts, adminUsers: 0 }).sentence,
        via: "mobile",
      },
    });

    return NextResponse.json({
      ok: true,
      message: enabled ? `${moduleDef.name} is on.` : `${moduleDef.name} is off. No data was deleted.`,
      module: { key: upperKey, enabled },
    });
  } catch (err: unknown) {
    console.error("[api/v1/modules PATCH]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't change that module. Try again." },
      { status: 500 }
    );
  }
}
