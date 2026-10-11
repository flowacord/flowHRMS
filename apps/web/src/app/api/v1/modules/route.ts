import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { MODULES, FEATURES, MODULE_DEPENDENCIES, isModuleBuilt, type ModuleKey } from "@/lib/catalog";

export const dynamic = "force-dynamic";

/**
 * Helper to resolve tenant and actor user from incoming request
 */
async function resolveContext(req: NextRequest) {
  const db = getDb();
  const headerEmail = req.headers.get("x-user-email");
  const headerUserId = req.headers.get("x-user-id");
  const headerTenantId = req.headers.get("x-tenant-id");

  const isUuid = (val?: string | null) =>
    Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

  let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;
  let actorUserId: string | null = isUuid(headerUserId) ? headerUserId : null;

  if (!tenantId && (headerEmail || headerUserId)) {
    const user = await db.user.findFirst({
      where: headerEmail
        ? { email: { equals: headerEmail, mode: "insensitive" } }
        : isUuid(headerUserId)
          ? { id: headerUserId! }
          : undefined,
      include: { memberships: { take: 1 } },
    }).catch(() => null);

    if (user) {
      tenantId = user.memberships?.[0]?.tenantId ?? null;
      actorUserId = user.id;
    }
  }

  if (!tenantId) {
    tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9"; // Standard default tenant
  }

  return { db, tenantId, actorUserId };
}

/**
 * Mobile Module Management API (GET /api/v1/modules)
 * Returns live database-backed module entitlements and granular feature toggles.
 */
export async function GET(req: NextRequest) {
  try {
    const { db, tenantId } = await resolveContext(req);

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
        include: { feature: true },
      }),
    ]);

    const moduleSettingMap = new Map<string, boolean>();
    tenantModuleSettings.forEach((s) => {
      moduleSettingMap.set(s.module.key.toUpperCase(), s.enabled);
    });

    const featureSettingMap = new Map<string, boolean>();
    tenantFeatureSettings.forEach((f) => {
      featureSettingMap.set(`${f.feature.moduleId}_${f.feature.key.toLowerCase()}`, f.enabled);
      featureSettingMap.set(f.feature.key.toLowerCase(), f.enabled);
    });

    // Build comprehensive list based on database modules (and ensure catalog standard modules)
    const modulesList = dbModules
      .filter((m) => isModuleBuilt(m.key))
      .map((m) => {
        const key = m.key.toUpperCase();
        const catalogDef = MODULES[key as ModuleKey];
        const isCore = m.category === "CORE" || key === "EMPLOYEES";

        // Enabled state: CORE is always true, otherwise check tenantModuleSetting, fallback to standard default
        const isExplicitlySet = moduleSettingMap.has(key);
        const enabled = isCore
          ? true
          : isExplicitlySet
            ? Boolean(moduleSettingMap.get(key))
            : m.category === "STANDARD";

        // Map sub-features for this module
        const featureControls = m.features.map((f) => {
          const fKey = f.key.toLowerCase();
          const isFExplicitlySet = featureSettingMap.has(`${m.id}_${fKey}`) || featureSettingMap.has(fKey);
          const fEnabled = isFExplicitlySet
            ? Boolean(featureSettingMap.get(`${m.id}_${fKey}`) ?? featureSettingMap.get(fKey))
            : f.defaultEnabled;

          return {
            id: f.id,
            key: f.key,
            label: f.name,
            enabled: fEnabled,
          };
        });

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
          sortOrder: m.sortOrder,
          featureControls,
        };
      });

    return NextResponse.json({
      ok: true,
      data: modulesList,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load modules";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

/**
 * Mobile Module Management API (PATCH /api/v1/modules)
 * Supports toggling both full modules and granular feature switches.
 */
export async function PATCH(req: NextRequest) {
  try {
    const { db, tenantId, actorUserId } = await resolveContext(req);
    const body = await req.json().catch(() => ({}));
    const { key, featureKey, enabled, reason } = body;

    // 1. Feature Switch Toggle
    if (featureKey) {
      const feature = await db.feature.findFirst({
        where: { key: { equals: featureKey, mode: "insensitive" } },
        include: { module: true },
      });

      if (!feature) {
        return NextResponse.json(
          { ok: false, error: `Feature control "${featureKey}" not found.` },
          { status: 404 }
        );
      }

      await db.tenantFeatureSetting.upsert({
        where: {
          tenantId_featureId: {
            tenantId,
            featureId: feature.id,
          },
        },
        update: {
          enabled: Boolean(enabled),
          updatedById: actorUserId,
        },
        create: {
          tenantId,
          featureId: feature.id,
          enabled: Boolean(enabled),
          updatedById: actorUserId,
        },
      });

      return NextResponse.json({
        ok: true,
        message: `Feature "${feature.name}" ${enabled ? "enabled" : "disabled"}.`,
        feature: { key: featureKey, enabled: Boolean(enabled) },
      });
    }

    // 2. Module Toggle
    if (!key) {
      return NextResponse.json(
        { ok: false, error: "Module key is required." },
        { status: 400 }
      );
    }

    const upperKey = key.toUpperCase();

    // Core immutability protection
    if (upperKey === "EMPLOYEES") {
      return NextResponse.json(
        {
          ok: false,
          error: "Core Employee Management cannot be disabled. Required for workforce identity and access control.",
        },
        { status: 422 }
      );
    }

    // Check Module in DB
    const moduleRecord = await db.module.findUnique({
      where: { key: upperKey },
    });

    if (!moduleRecord) {
      return NextResponse.json(
        { ok: false, error: `Module "${key}" not found in system catalog.` },
        { status: 404 }
      );
    }

    if (moduleRecord.category === "CORE") {
      return NextResponse.json(
        { ok: false, error: `Core module "${moduleRecord.name}" is always active.` },
        { status: 422 }
      );
    }

    // Dependency verification
    if (enabled) {
      // Check required modules
      const deps = MODULE_DEPENDENCIES.filter((d) => d.module === upperKey);
      if (deps.length > 0) {
        const requiredKeys = deps.map((d) => d.requires);
        const requiredSettings = await db.tenantModuleSetting.findMany({
          where: {
            tenantId,
            module: { key: { in: requiredKeys } },
            enabled: true,
          },
          include: { module: true },
        });

        const activeRequiredKeys = new Set(
          requiredSettings.map((s) => s.module.key.toUpperCase())
        );
        // EMPLOYEES is always on
        activeRequiredKeys.add("EMPLOYEES");

        for (const dep of deps) {
          if (!activeRequiredKeys.has(dep.requires)) {
            const reqName = MODULES[dep.requires]?.name || dep.requires;
            return NextResponse.json(
              {
                ok: false,
                error: `${moduleRecord.name} requires ${reqName} to be active first.`,
              },
              { status: 422 }
            );
          }
        }
      }
    } else {
      // Disabling: check if other active modules require this module
      const dependents = MODULE_DEPENDENCIES.filter((d) => d.requires === upperKey);
      if (dependents.length > 0) {
        const depKeys = dependents.map((d) => d.module);
        const activeDependents = await db.tenantModuleSetting.findMany({
          where: {
            tenantId,
            module: { key: { in: depKeys } },
            enabled: true,
          },
          include: { module: true },
        });

        if (activeDependents.length > 0) {
          const names = activeDependents.map((s) => s.module.name).join(", ");
          return NextResponse.json(
            {
              ok: false,
              error: `Cannot disable ${moduleRecord.name}. The active module(s) [${names}] depend on it. Please disable them first.`,
            },
            { status: 422 }
          );
        }
      }
    }

    // Persist to tenantModuleSetting
    await db.tenantModuleSetting.upsert({
      where: {
        tenantId_moduleId: {
          tenantId,
          moduleId: moduleRecord.id,
        },
      },
      update: {
        enabled: Boolean(enabled),
        updatedById: actorUserId,
      },
      create: {
        tenantId,
        moduleId: moduleRecord.id,
        enabled: Boolean(enabled),
        updatedById: actorUserId,
      },
    });

    // Record audit event in PostgreSQL
    if (actorUserId) {
      await db.auditEvent.create({
        data: {
          tenantId,
          actorUserId,
          actorType: "USER",
          action: enabled ? "module.enabled" : "module.disabled",
          entityType: "module",
          entityId: moduleRecord.id,
          reason: reason?.trim() || `Toggled via Mobile Module Management`,
          metadata: {
            moduleKey: upperKey,
            moduleName: moduleRecord.name,
            timestamp: new Date().toISOString(),
          },
        },
      }).catch(() => null);
    }

    return NextResponse.json({
      ok: true,
      message: `Module "${moduleRecord.name}" is now ${enabled ? "enabled" : "disabled"}.`,
      module: { key: upperKey, enabled: Boolean(enabled) },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to toggle module";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

