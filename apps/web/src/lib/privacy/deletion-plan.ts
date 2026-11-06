/**
 * What deleting one person's FlowHRMS account does to each kind of data —
 * worked out from a snapshot of their records, before anything is touched.
 *
 * Pure: no database. The snapshot is read by snapshot.ts; the dry run
 * (scripts/account-deletion-plan.ts) prints this plan, and
 * account-closure.ts carries it out. Deletion happens in two steps (the
 * owner's decision, 6 Nov 2026):
 *
 * 1. CLOSING, when Flowacord acts on the request: sign-in blocked for good,
 *    every membership ended (unlinked from the company), push tokens
 *    deleted so the phone gets nothing more. Everything else is kept,
 *    unlinked, for ACCOUNT_RETENTION_DAYS (retention.ts).
 * 2. PURGE, by the scheduled job, ACCOUNT_RETENTION_DAYS after closing — the
 *    treatments below:
 *
 * - DELETE    Flowacord's own data about the person, which no employer needs:
 *             sign-in, push tokens, notifications, verification codes, the
 *             profile photo, and ALL route tracking (raw points, steps,
 *             signals and the route-day summaries — never a wage or
 *             attendance record).
 * - ANONYMISE the profile: name, email, mobile, blood group, vehicle.
 * - EMPLOYER  work records the employer may have to keep by law (attendance,
 *             leave, pay, documents, expenses, tasks, field visits and their
 *             photos): they stay with the company, under "Deleted user".
 * - KEEP      evidence and security logs: consent records, data requests,
 *             audit events (>= 1 year), tax invoices.
 *
 * A file is deleted only if it is verified to sit under its record
 * (file-owner.ts); otherwise it is CHECK: looked at by hand, never deleted.
 *
 * STOPs are conditions under which the plan must not be carried out yet.
 */

export const DELETION_TREATMENTS = ["DELETE", "ANONYMISE", "EMPLOYER", "KEEP"] as const;
export type Treatment = (typeof DELETION_TREATMENTS)[number];
/** Files also: CHECK, not verified as this record's file, so never deleted by the plan. */
export type FileTreatment = Treatment | "CHECK";

/** A stored file: a private Storage path, or one of our Cloudinary links. */
export interface StoredFile {
  kind: "profile photo" | "document" | "receipt" | "task proof" | "visit photo";
  bucket: string;
  path: string;
  /** Record it belongs to: the file goes when (and only if) the record goes. */
  recordId: string;
  /** Verified to sit under its record in this company (file-owner.ts). */
  verified: boolean;
}

export interface MembershipSnapshot {
  id: string;
  tenantId: string;
  tenantName: string;
  roleKey: string;
  status: string;
  /** Other ACTIVE owners of this company, besides this person. */
  otherActiveOwners: number;
  profile: { photoPath: string | null; bloodGroup: string | null; fieldVehicleKey: string | null };
  /** Row counts, by table. */
  counts: Record<string, number>;
  files: StoredFile[];
}

export interface PersonSnapshot {
  user: {
    id: string;
    displayName: string;
    hasEmail: boolean;
    hasPhone: boolean;
    authUserId: string | null;
    status: string;
    isPlatformAdmin: boolean;
    /** Set once the account is closed (status DELETED); null before. */
    closedAt?: Date | null;
    /** Set once the scheduled purge has erased it. */
    purgedAt?: Date | null;
  };
  /** Does Supabase Auth still hold the sign-in? */
  authUserExists: boolean;
  memberships: MembershipSnapshot[];
  /** Person-level rows (not per company). */
  personal: Record<string, number>;
  /** Evidence and logs that are kept. */
  retained: Record<string, number>;
  openDeletionRequests: number;
}

export interface PlanItem {
  treatment: Treatment;
  /** The table or group, as a stable key. */
  key: string;
  what: string;
  /** Which company, when it is one membership's. */
  company?: string;
  count: number;
  /** The rule that decides it. */
  why: string;
}

export interface DeletionPlan {
  stops: string[];
  warnings: string[];
  items: PlanItem[];
  files: Array<StoredFile & { treatment: FileTreatment; company: string }>;
  signIn: { treatment: Treatment; authUserId: string | null; exists: boolean; why: string };
  /** Each published promise, and whether the plan keeps it. */
  promises: Array<{ promise: string; plan: string; kept: boolean }>;
}

/** Route tracking, raw and summarised: deleted at the purge, whatever the employer keeps. */
export const ROUTE_TABLES = ["routePoints", "routeSteps", "routeSignals", "routeDays"] as const;

const ROUTE_LABELS: Record<(typeof ROUTE_TABLES)[number], string> = {
  routePoints: "Route tracking: location points",
  routeSteps: "Route tracking: step counts",
  routeSignals: "Route tracking: start/stop signals",
  routeDays: "Route tracking: day summaries (distance, stops, last position)",
};

/** Work records: the employer decides, by law. Labels for the plan. */
export const EMPLOYER_TABLES: Record<string, string> = {
  attendance: "Attendance days and punches",
  leave: "Leave requests",
  tasks: "Tasks assigned (and their proof)",
  documents: "Employee documents",
  expenseClaims: "Expense claims (and receipts)",
  payrollLines: "Payroll lines / payslips",
  salaryStructures: "Salary structures",
  fieldTrips: "Field trips",
  fieldVisits: "Field visits (and their photos)",
  fieldConveyances: "Travel-allowance evidence",
  performance: "Performance events, badges, kudos, rewards",
};

const PERSONAL_LABELS: Record<string, string> = {
  pushDevices: "Push tokens (phones that get this person's notifications)",
  notifications: "In-app notifications (and their pending pushes)",
  featureExceptions: "Per-person feature settings",
  emailVerifications: "Email verification codes",
  signupVerifications: "Sign-up codes sent to their email or mobile",
  identityOperations: "Invitation sign-in set-ups (hold the email)",
};

export function buildDeletionPlan(s: PersonSnapshot): DeletionPlan {
  const stops: string[] = [];
  const warnings: string[] = [];
  const items: PlanItem[] = [];
  const files: DeletionPlan["files"] = [];

  if (s.user.isPlatformAdmin) {
    stops.push("This is a Flowacord platform admin. Remove platform access first (owner decision), then plan again.");
  }
  for (const m of s.memberships) {
    if (m.roleKey === "OWNER" && m.status === "ACTIVE" && m.otherActiveOwners === 0) {
      stops.push(
        `Only active owner of "${m.tenantName}": hand the company over or close it first (runbook §5), then plan again.`,
      );
    }
  }
  if (s.user.purgedAt) {
    stops.push("Already erased by the scheduled purge: nothing left to do.");
  }
  if (s.openDeletionRequests === 0 && !s.user.closedAt) {
    warnings.push("No open deletion request for this person: record one first (runbook §1).");
  }
  if (s.memberships.length === 0) {
    warnings.push("No company memberships: only the person-level rows and the sign-in apply.");
  }

  // Person-level: always deleted.
  for (const [key, label] of Object.entries(PERSONAL_LABELS)) {
    const count = s.personal[key] ?? 0;
    if (count > 0) {
      items.push({ treatment: "DELETE", key, what: label, count, why: "Flowacord's own data; no employer needs it" });
    }
  }

  for (const m of s.memberships) {
    const company = m.tenantName;
    for (const table of ROUTE_TABLES) {
      const count = m.counts[table] ?? 0;
      if (count > 0) {
        items.push({
          treatment: "DELETE",
          key: table,
          what: ROUTE_LABELS[table],
          company,
          count,
          why: "Where the person went; not a wage or attendance record (owner's decision, 6 Nov 2026)",
        });
      }
    }
    const profile = [
      m.profile.photoPath && "photo",
      m.profile.bloodGroup && "blood group",
      m.profile.fieldVehicleKey && "vehicle",
    ].filter(Boolean);
    if (profile.length > 0) {
      items.push({
        treatment: "ANONYMISE",
        key: "membershipProfile",
        what: `Profile on this membership: ${profile.join(", ")}`,
        company,
        count: 1,
        why: "Promised: profile erased",
      });
    }
    for (const [table, label] of Object.entries(EMPLOYER_TABLES)) {
      const count = m.counts[table] ?? 0;
      if (count > 0) {
        items.push({
          treatment: "EMPLOYER",
          key: table,
          what: label,
          company,
          count,
          why: 'Work record: stays with the company, under "Deleted user", as long as the law requires',
        });
      }
    }
    for (const f of m.files) {
      files.push({
        ...f,
        company,
        treatment: !f.verified ? "CHECK" : f.kind === "profile photo" ? "DELETE" : "EMPLOYER",
      });
    }
  }

  items.push({
    treatment: "ANONYMISE",
    key: "login",
    what: 'Login: name → "Deleted user", email, mobile and verified-mobile cleared (status stays DELETED)',
    count: 1,
    why: "Promised: profile erased; past actions then show as Deleted user",
  });

  for (const [key, count] of Object.entries(s.retained)) {
    if (count > 0) {
      items.push({
        treatment: "KEEP",
        key,
        what: key,
        count,
        why:
          key === "auditEvents"
            ? "Security logs kept at least one year (published)"
            : key === "billingPayments"
              ? "Tax invoices: tax law requires them"
              : "Evidence of consent and of this request (published)",
      });
    }
  }

  const signIn: DeletionPlan["signIn"] = {
    treatment: "DELETE",
    authUserId: s.user.authUserId,
    exists: s.authUserExists,
    why: "Blocked for good when the account is closed; deleted from Supabase Auth at the purge.",
  };
  if (!s.user.authUserId) {
    warnings.push("No sign-in linked to this login: check Supabase Auth by email for a leftover one.");
  } else if (!s.authUserExists) {
    warnings.push("The linked sign-in is already gone from Supabase Auth.");
  }

  const has = (t: Treatment, key: string) => items.some((i) => i.treatment === t && i.key === key);
  /** A kept table is never given any other treatment. */
  const onlyKept = (...keys: string[]) => !items.some((i) => i.treatment !== "KEEP" && keys.includes(i.key));
  const unverified = files.filter((f) => f.treatment === "CHECK").length;
  if (unverified > 0) {
    warnings.push(`${unverified} file link(s) are not filed under their record: left alone, look at them by hand.`);
  }
  const pushes = s.personal.pushDevices ?? 0;
  const promises: DeletionPlan["promises"] = [
    {
      promise: "Your sign-in account and access: closed and deleted",
      plan: s.user.authUserId
        ? "Blocked at closing (status DELETED, Supabase sign-in banned); deleted at the purge"
        : "No linked sign-in — check by email",
      kept: Boolean(s.user.authUserId) || !s.authUserExists,
    },
    {
      promise: "Your profile — name, email, mobile number, photo, blood group: erased",
      plan: "Login anonymised; membership photo, blood group and vehicle cleared; photo file deleted",
      kept: has("ANONYMISE", "login"),
    },
    {
      promise: "No more notifications to your phone",
      plan: pushes > 0 ? `${pushes} push token(s) deleted at closing` : "No push tokens on record",
      kept: pushes === 0 || has("DELETE", "pushDevices"),
    },
    {
      promise: "Work records kept by your employer as long as the law requires",
      plan: items.some((i) => i.treatment === "EMPLOYER") ? 'Kept with the company under "Deleted user"; files with their records' : "None",
      kept: true,
    },
    {
      promise: "Record of your consent and of this request: kept",
      plan: "consent_records and data_requests not touched",
      kept: onlyKept("consentRecords", "dataRequests"),
    },
    {
      promise: "Security logs kept for at least one year",
      plan: "audit_events not touched (actor shows as Deleted user)",
      kept: onlyKept("auditEvents"),
    },
    {
      promise: "Tax invoices and payment records: kept",
      plan: "billing_payments not touched",
      kept: onlyKept("billingPayments"),
    },
  ];

  return { stops, warnings, items, files, signIn, promises };
}
