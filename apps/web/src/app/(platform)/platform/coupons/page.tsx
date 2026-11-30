import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { couponDate, describeCoupon, type CouponRecord } from "@/lib/billing/coupons";
import { formatPaise } from "@/lib/billing/pricing";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { Table } from "@/components/ui/Table";
import type { Status } from "@/lib/status";
import { CouponSearch } from "./CouponSearch";

export const metadata: Metadata = { title: "Coupons" };

interface Row {
  id: string;
  code: string;
  discount: string;
  valid: string;
  uses: string;
  given: string;
  status: Status;
}

/** "1 Dec 2026 – 31 Dec 2026", or "From 1 Dec 2026" when it has no end. */
function validText(from: Date, until: Date | null): string {
  return until ? `${couponDate(from)} – ${couponDate(until)}` : `From ${couponDate(from)}`;
}

/** The discount alone, e.g. "25% off, at most ₹2,000" (the first part of describeCoupon). */
function discountText(c: CouponRecord): string {
  return describeCoupon(c).split(" · ")[0];
}

export default async function CouponsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requirePlatformAdmin();
  const db = getDb();
  const q = ((await searchParams).q ?? "").trim().slice(0, 40);
  const searching = q.length >= 2;

  const coupons = await db.coupon.findMany({
    where: searching ? { code: { contains: q, mode: "insensitive" } } : {},
    orderBy: { createdAt: "desc" },
  });
  // Only paid orders count as use.
  const paid = await db.billingPayment.groupBy({
    by: ["couponId"],
    where: { status: "PAID", couponId: { in: coupons.map((c) => c.id) } },
    _count: { _all: true },
    _sum: { discountPaise: true },
  });
  const usage = new Map(paid.map((g) => [g.couponId, { uses: g._count._all, paise: g._sum.discountPaise ?? 0 }]));

  const rows: Row[] = coupons.map((c) => {
    const u = usage.get(c.id) ?? { uses: 0, paise: 0 };
    return {
      id: c.id,
      code: c.code,
      discount: discountText(c),
      valid: validText(c.validFrom, c.validUntil),
      uses: c.maxUses === null ? `${u.uses.toLocaleString("en-IN")} · no limit` : `${u.uses.toLocaleString("en-IN")} of ${c.maxUses.toLocaleString("en-IN")}`,
      given: formatPaise(u.paise),
      status: c.active
        ? { key: "coupon-active", label: "Active", tone: "success" }
        : { key: "coupon-off", label: "Off", tone: "neutral" },
    };
  });

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-h1 text-text-primary">Coupons</h1>
          <p className="mt-1 text-secondary text-text-secondary" aria-live="polite">
            {searching
              ? `${rows.length} ${rows.length === 1 ? "match" : "matches"} for “${q}”.`
              : `${rows.length} ${rows.length === 1 ? "coupon" : "coupons"}, newest first.`}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <CouponSearch initialQuery={searching ? q : ""} />
          <Link
            href="/platform/coupons/new"
            className="inline-flex h-11 items-center rounded-button bg-brand-primary px-4 font-heading text-label text-text-on-primary hover:bg-brand-primary-hover"
          >
            New coupon
          </Link>
        </div>
      </div>

      <div className="mt-5">
        <Table<Row>
          caption="Coupon codes"
          rows={rows}
          rowKey={(r) => r.id}
          dense
          empty={
            <Card>
              {searching ? (
                <EmptyState title={`No coupon matches “${q}”.`} body="Search looks at the code." />
              ) : (
                <EmptyState title="No coupons yet." body="Create a code to give companies a discount when they subscribe." />
              )}
            </Card>
          }
          columns={[
            {
              key: "code",
              header: "Code",
              rowHeader: true,
              render: (r) => (
                <Link
                  href={`/platform/coupons/${r.id}`}
                  className="font-mono font-semibold text-brand-primary underline-offset-2 hover:underline"
                >
                  {r.code}
                </Link>
              ),
            },
            { key: "discount", header: "Discount", render: (r) => r.discount },
            { key: "valid", header: "Valid", render: (r) => r.valid },
            { key: "uses", header: "Uses", render: (r) => r.uses },
            { key: "given", header: "Discount given", numeric: true, render: (r) => r.given },
            { key: "status", header: "Status", render: (r) => <StatusChip status={r.status} size="sm" /> },
          ]}
          renderMobileCard={(r) => (
            <div className="flex flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <Link
                  href={`/platform/coupons/${r.id}`}
                  className="font-mono font-semibold text-brand-primary underline-offset-2 hover:underline"
                >
                  {r.code}
                </Link>
                <StatusChip status={r.status} size="sm" />
              </div>
              <p className="text-secondary text-text-secondary">
                {r.discount} · {r.valid}
              </p>
              <p className="text-secondary text-text-secondary">
                Uses {r.uses} · {r.given} given
              </p>
            </div>
          )}
        />
      </div>
    </>
  );
}
