import Link from "next/link";
import { maskMobile } from "@flowhrms/validation";
import type { Metadata } from "next";
import { getDb } from "@/lib/db";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { Card } from "@/components/ui/Card";
import { StatusChip } from "@/components/ui/StatusChip";
import { Table } from "@/components/ui/Table";
import { EmptyState } from "@/components/ui/EmptyState";
import type { Status } from "@/lib/status";
import { TenantStatusControl } from "./TenantStatusControl";
import { DeleteCompanyControl } from "./DeleteCompanyControl";
import { CompanyStatusFilter, type CompanyStatusFilterValue } from "./CompanyStatusFilter";
import { CompanySearch } from "./CompanySearch";
import type { Prisma } from "@/generated/prisma/client";
import { accessState } from "@/lib/billing/pricing";
import { mobileSearchConditions, mobileSearchDigits } from "@/lib/users/mobile-search";

export const metadata: Metadata = { title: "Companies" };

interface Row {
  id: string;
  name: string;
  slug: string;
  people: number;
  activity: string;
  created: string;
  status: "ACTIVE" | "SUSPENDED" | "ARCHIVED";
  plan: Status;
  /** Flowacord's own workspace: never deleted from this screen. */
  internal: boolean;
  ownerJoined: boolean | null;
  /** When the trial or paid period ends; null for Internal. */
  expires: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerPhone: string | null;
  /** While searching: the person the search found, when it wasn't the company itself. */
  matched: string | null;
}

/** `?status=` → the filter; anything unknown is the default, Active. */
function statusFilter(value: string | undefined): CompanyStatusFilterValue {
  return value === "suspended" || value === "all" ? value : "active";
}

function planStatus(
  t: { plan: "TRIAL" | "PAID" | "INTERNAL"; trialEndsAt: Date | null; paidUntil: Date | null },
  now: Date,
): Status {
  const a = accessState(t, now);
  switch (a.kind) {
    case "paid":
      return { key: "plan-paid", label: a.daysLeft === null ? "Paid" : `Paid · ${a.daysLeft}d left`, tone: "success" };
    case "grace":
      return { key: "plan-grace", label: `Grace · ${a.daysLeft}d`, tone: "warning" };
    case "lapsed":
      return { key: "plan-lapsed", label: "Plan ended", tone: "warning" };
    case "trial":
      return { key: "plan-trial", label: a.daysLeft === null ? "Trial" : `Trial · ${a.daysLeft}d left`, tone: "info" };
    case "trial_ended":
      return { key: "plan-ended", label: "Trial ended", tone: "warning" };
    default:
      return { key: "plan-internal", label: "Internal", tone: "neutral" };
  }
}

function tenantStatus(key: Row["status"]): Status {
  if (key === "ACTIVE") return { key: "tenant-active", label: "Active", tone: "success" };
  if (key === "SUSPENDED")
    return { key: "tenant-suspended", label: "Suspended", tone: "warning" };
  return { key: "tenant-archived", label: "Archived", tone: "neutral" };
}

/**
 * What a search looks in: the company's own details, and every person in it
 * (not Flowacord's hidden support member). Typed digits also match mobiles,
 * fuzzily (lib/users/mobile-search.ts): any format, partial, or one digit
 * off; at least 4 digits here, because the search spans every company.
 *
 * The number match is kept on purpose: this page is for Flowacord platform
 * admins only, who may Show any owner's number and look companies up by a
 * caller's number. It is not a company session, so the support-session and
 * role limits on number search (canSearchByMobile) do not apply here.
 */
function personWhere(q: string, phone: Prisma.UserWhereInput[]): Prisma.TenantMembershipWhereInput {
  const text = { contains: q, mode: "insensitive" as const };
  const person: Prisma.UserWhereInput[] = [{ displayName: text }, { email: text }, ...phone];
  return { status: { not: "SUPPORT" }, user: { OR: person } };
}

/** The fuzzy number conditions for a platform search (4+ digits). */
async function platformPhoneConditions(
  db: ReturnType<typeof getDb>,
  q: string,
): Promise<Prisma.UserWhereInput[]> {
  const digits = mobileSearchDigits(q);
  if (!digits || digits.length < 4) return [];
  return mobileSearchConditions(db, q, null);
}

function searchWhere(q: string, phone: Prisma.UserWhereInput[]): Prisma.TenantWhereInput {
  const text = { contains: q, mode: "insensitive" as const };
  return {
    OR: [
      { name: text },
      { slug: text },
      { billingName: text },
      { billingGstin: text },
      { addressCity: text },
      { memberships: { some: personWhere(q, phone) } },
    ],
  };
}

/** A calendar date in India, e.g. "5 Dec 2026" (not en-GB's "Sept"). */
function dateIn(date: Date | null): string | null {
  if (!date) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")}`;
}

function when(date: Date | null): string {
  if (!date) return "Never";
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  return dateIn(date)!;
}

export default async function PlatformCompaniesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  await requirePlatformAdmin();
  const db = getDb();
  const params = await searchParams;
  const filter = statusFilter(params.status);
  // Searching looks across every status: a company you're hunting for may be suspended.
  const q = (params.q ?? "").trim().slice(0, 100);
  const searching = q.length >= 2;

  const byStatus = await db.tenant.groupBy({ by: ["status"], _count: { _all: true } });
  const countOf = (s: Row["status"]) => byStatus.find((g) => g.status === s)?._count._all ?? 0;
  const counts = {
    active: countOf("ACTIVE"),
    suspended: countOf("SUSPENDED"),
    all: byStatus.reduce((sum, g) => sum + g._count._all, 0),
  };

  const phone = searching ? await platformPhoneConditions(db, q) : [];
  const tenants = await db.tenant.findMany({
    where: searching
      ? searchWhere(q, phone)
      : filter === "active"
        ? { status: "ACTIVE" }
        : filter === "suspended"
          ? { status: "SUSPENDED" }
          : {},
    orderBy: { createdAt: "desc" },
    include: {
      // Not the hidden Flowacord support member (lib/auth/support.ts).
      _count: { select: { memberships: { where: { status: { not: "SUPPORT" } } } } },
      // The truest sign of life for a workforce product: a company nobody
      // checks into is one about to leave, and that is worth seeing before
      // the renewal conversation rather than after it.
      attendanceRecords: {
        orderBy: { workDate: "desc" },
        take: 1,
        select: { workDate: true },
      },
      memberships: {
        where: { role: { key: "OWNER" }, status: { not: "SUPPORT" } },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { status: true, user: { select: { displayName: true, email: true, phone: true } } },
      },
    },
  });
  const now = new Date();

  // While searching: for companies found through a person rather than their
  // own details, who that person is.
  const matchedBy = new Map<string, string>();
  if (searching && tenants.length > 0) {
    const lower = q.toLowerCase();
    const viaPerson = tenants.filter(
      (t) =>
        ![t.name, t.slug, t.billingName, t.billingGstin, t.addressCity].some((v) =>
          v?.toLowerCase().includes(lower),
        ),
    );
    if (viaPerson.length > 0) {
      const found = await db.tenantMembership.findMany({
        where: { tenantId: { in: viaPerson.map((t) => t.id) }, ...personWhere(q, phone) },
        orderBy: { createdAt: "asc" },
        select: { tenantId: true, user: { select: { displayName: true, email: true } } },
      });
      // The owner already has their own columns; name anyone else who matched.
      const ownerEmail = new Map(tenants.map((t) => [t.id, t.memberships[0]?.user.email ?? null]));
      for (const m of found) {
        if (matchedBy.has(m.tenantId) || m.user.email === ownerEmail.get(m.tenantId)) continue;
        matchedBy.set(m.tenantId, `${m.user.displayName} · ${m.user.email}`);
      }
    }
  }

  const rows: Row[] = tenants.map((t) => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    people: t._count.memberships,
    activity: when(t.attendanceRecords[0]?.workDate ?? null),
    created: when(t.createdAt),
    status: t.status,
    plan: planStatus(t, now),
    internal: t.plan === "INTERNAL",
    ownerJoined: t.memberships[0] ? t.memberships[0].status === "ACTIVE" : null,
    expires: dateIn(t.plan === "TRIAL" ? t.trialEndsAt : t.plan === "PAID" ? t.paidUntil : null),
    ownerName: t.memberships[0]?.user.displayName ?? null,
    ownerEmail: t.memberships[0]?.user.email ?? null,
    ownerPhone: t.memberships[0] ? maskMobile(t.memberships[0].user.phone) : null,
    matched: matchedBy.get(t.id) ?? null,
  }));

  const showing = searching
    ? `${rows.length} ${rows.length === 1 ? "match" : "matches"} for “${q}”, across every status.`
    : filter === "all"
      ? null
      : `Showing ${rows.length} ${filter}.`;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-h1 text-text-primary">Companies</h1>
          <p className="mt-1 text-secondary text-text-secondary" aria-live="polite">
            {counts.all} on the platform.{showing && ` ${showing}`}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <CompanySearch initialQuery={searching ? q : ""} />
          <CompanyStatusFilter selected={filter} counts={counts} />
          <Link
            href="/platform/new"
            className="inline-flex h-11 items-center rounded-button bg-brand-primary px-4 font-heading text-label text-text-on-primary hover:bg-brand-primary-hover"
          >
            Add a company
          </Link>
        </div>
      </div>

      <div className="mt-5">
        <Table<Row>
          caption="Companies on the platform"
          rows={rows}
          rowKey={(row) => row.id}
          empty={
            <Card>
              {searching ? (
                <EmptyState
                  title={`No company matches “${q}”.`}
                  body="Search looks at company names, slugs, cities, billing names and GSTINs, and at the name, email and mobile of everyone in each company."
                />
              ) : counts.all === 0 ? (
                <EmptyState
                  title="No companies yet."
                  body="Add the first one — you'll get a link to send its owner."
                />
              ) : (
                <EmptyState
                  title={filter === "suspended" ? "No suspended companies." : "No active companies."}
                  body="Choose another status above to see the rest."
                />
              )}
            </Card>
          }
          dense
          columns={[
            {
              key: "name",
              header: "Company",
              rowHeader: true,
              render: (row) => (
                <Link
                  href={`/platform/companies/${row.id}`}
                  title={`${row.name} · ${row.slug}`}
                  className="block max-w-[13rem] truncate font-semibold text-brand-primary underline-offset-2 hover:underline"
                >
                  {row.name}
                </Link>
              ),
            },
            ...(matchedBy.size > 0
              ? [
                  {
                    key: "matched",
                    header: "Found via",
                    render: (row: Row) =>
                      row.matched ? (
                        <span title={row.matched} className="block max-w-[16rem] truncate text-text-secondary">
                          {row.matched}
                        </span>
                      ) : (
                        "—"
                      ),
                  },
                ]
              : []),
            {
              key: "plan",
              header: "Plan",
              render: (row) => <StatusChip status={row.plan} size="sm" />,
            },
            { key: "expires", header: "Expires", render: (row) => row.expires ?? "—" },
            { key: "ownerName", header: "Owner", render: (row) => row.ownerName ?? "—" },
            {
              key: "ownerEmail",
              header: "Email",
              render: (row) =>
                row.ownerEmail ? (
                  <a
                    href={`mailto:${row.ownerEmail}`}
                    title={row.ownerEmail}
                    className="block max-w-[14rem] truncate underline-offset-2 hover:underline"
                  >
                    {row.ownerEmail}
                  </a>
                ) : (
                  "—"
                ),
            },
            {
              key: "ownerPhone",
              header: "Mobile",
              render: (row) => <span className="tabular-nums">{row.ownerPhone ?? "—"}</span>,
            },
            {
              key: "owner",
              header: "Joined",
              render: (row) =>
                row.ownerJoined === null ? "—" : row.ownerJoined ? "Yes" : "Not yet",
            },
            { key: "people", header: "People", numeric: true, render: (row) => row.people },
            { key: "activity", header: "Last check-in", render: (row) => row.activity },
            { key: "created", header: "Added", render: (row) => row.created },
            {
              key: "status",
              header: "Status",
              render: (row) => <StatusChip status={tenantStatus(row.status)} size="sm" />,
            },
            {
              key: "action",
              header: "",
              render: (row) => <RowActions row={row} compact />,
            },
          ]}
          renderMobileCard={(row) => (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link
                    href={`/platform/companies/${row.id}`}
                    className="font-semibold text-brand-primary underline-offset-2 hover:underline"
                  >
                    {row.name}
                  </Link>
                  <p className="font-mono text-mono text-text-tertiary">{row.slug}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <StatusChip status={row.plan} size="sm" />
                  <StatusChip status={tenantStatus(row.status)} size="sm" />
                </div>
              </div>
              <dl className="flex flex-col gap-1 text-secondary text-text-secondary">
                <div className="flex justify-between gap-3">
                  <dt>Expires</dt>
                  <dd className="text-text-primary">{row.expires ?? "—"}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Owner</dt>
                  <dd className="min-w-0 truncate text-text-primary">{row.ownerName ?? "—"}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Email</dt>
                  <dd className="min-w-0 truncate text-text-primary">{row.ownerEmail ?? "—"}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Mobile</dt>
                  <dd className="text-text-primary">{row.ownerPhone ?? "—"}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>People</dt>
                  <dd className="text-text-primary">{row.people}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Last check-in</dt>
                  <dd className="text-text-primary">{row.activity}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Added</dt>
                  <dd className="text-text-primary">{row.created}</dd>
                </div>
              </dl>
              <RowActions row={row} />
            </div>
          )}
        />
      </div>
    </>
  );
}

/** Suspend or restore, and delete — never for Flowacord's own workspace. */
function RowActions({ row, compact = false }: { row: Row; compact?: boolean }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <TenantStatusControl
        tenantId={row.id}
        name={row.name}
        status={row.status}
        people={row.people}
        size={compact ? "xs" : "sm"}
      />
      {!row.internal && (
        <DeleteCompanyControl tenantId={row.id} name={row.name} slug={row.slug} people={row.people} />
      )}
    </div>
  );
}
