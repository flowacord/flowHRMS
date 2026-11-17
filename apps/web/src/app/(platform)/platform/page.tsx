import Link from "next/link";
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
import { accessState } from "@/lib/billing/pricing";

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

function when(date: Date | null): string {
  if (!date) return "Never";
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export default async function PlatformCompaniesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  await requirePlatformAdmin();
  const db = getDb();
  const filter = statusFilter((await searchParams).status);

  const byStatus = await db.tenant.groupBy({ by: ["status"], _count: { _all: true } });
  const countOf = (s: Row["status"]) => byStatus.find((g) => g.status === s)?._count._all ?? 0;
  const counts = {
    active: countOf("ACTIVE"),
    suspended: countOf("SUSPENDED"),
    all: byStatus.reduce((sum, g) => sum + g._count._all, 0),
  };

  const tenants = await db.tenant.findMany({
    where: filter === "active" ? { status: "ACTIVE" } : filter === "suspended" ? { status: "SUSPENDED" } : {},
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
        select: { status: true },
      },
    },
  });
  const now = new Date();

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
  }));

  const showing =
    filter === "all" ? null : `Showing ${rows.length} ${filter}.`;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-h1 text-text-primary">Companies</h1>
          <p className="mt-1 text-secondary text-text-secondary" aria-live="polite">
            {counts.all} on the platform.{showing && ` ${showing}`}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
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
              {counts.all === 0 ? (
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
          columns={[
            {
              key: "name",
              header: "Company",
              rowHeader: true,
              render: (row) => (
                <span className="block">
                  <Link
                    href={`/platform/companies/${row.id}`}
                    className="block font-semibold text-brand-primary underline-offset-2 hover:underline"
                  >
                    {row.name}
                  </Link>
                  <span className="block font-mono text-mono text-text-tertiary">
                    {row.slug}
                  </span>
                </span>
              ),
            },
            {
              key: "plan",
              header: "Plan",
              render: (row) => <StatusChip status={row.plan} size="sm" />,
            },
            {
              key: "owner",
              header: "Owner joined",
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
              render: (row) => <RowActions row={row} />,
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
function RowActions({ row }: { row: Row }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <TenantStatusControl tenantId={row.id} name={row.name} status={row.status} people={row.people} />
      {!row.internal && (
        <DeleteCompanyControl tenantId={row.id} name={row.name} slug={row.slug} people={row.people} />
      )}
    </div>
  );
}
