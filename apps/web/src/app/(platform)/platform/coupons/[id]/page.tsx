import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { couponDate, istYmd } from "@/lib/billing/coupons";
import { formatPaise } from "@/lib/billing/pricing";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Table } from "@/components/ui/Table";
import { CouponForm } from "../CouponForm";

export const metadata: Metadata = { title: "Coupon" };

interface Use {
  id: string;
  tenantId: string;
  company: string;
  paidAt: string;
  plan: string;
  cycle: string;
  discount: string;
  invoice: string | null;
}

export default async function CouponPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const db = getDb();
  const coupon = await db.coupon.findUnique({ where: { id } });
  if (!coupon) notFound();

  // Only paid orders count as use.
  const payments = await db.billingPayment.findMany({
    where: { couponId: coupon.id, status: "PAID" },
    orderBy: { paidAt: "desc" },
    select: {
      id: true,
      tenantId: true,
      tenantName: true,
      paidAt: true,
      planName: true,
      cycle: true,
      discountPaise: true,
      invoiceNumber: true,
    },
  });
  const given = payments.reduce((sum, p) => sum + p.discountPaise, 0);
  const rows: Use[] = payments.map((p) => ({
    id: p.id,
    tenantId: p.tenantId,
    company: p.tenantName,
    paidAt: p.paidAt ? couponDate(p.paidAt) : "—",
    plan: p.planName,
    cycle: p.cycle === "ANNUAL" ? "Yearly" : "Monthly",
    discount: formatPaise(p.discountPaise),
    invoice: p.invoiceNumber,
  }));
  const linkClass = "text-brand-primary underline-offset-2 hover:underline";
  // The company's page in the platform, and its tax invoice: the invoice page
  // (/subscription/invoice/[id]) is open to platform admins as well.
  const company = (r: Use) => (
    <Link href={`/platform/companies/${r.tenantId}`} className={linkClass}>
      {r.company}
    </Link>
  );
  const invoice = (r: Use) =>
    r.invoice ? (
      <Link href={`/subscription/invoice/${r.id}`} className={linkClass}>
        {r.invoice}
      </Link>
    ) : (
      "—"
    );

  return (
    <>
      <Link href="/platform/coupons" className="text-secondary text-brand-primary underline-offset-2 hover:underline">
        ← Coupons
      </Link>
      <h1 className="mt-2 font-heading text-h1 text-text-primary">{coupon.code}</h1>
      <div className="mt-5">
        <CouponForm
          coupon={{
            id: coupon.id,
            code: coupon.code,
            description: coupon.description,
            kind: coupon.kind,
            percent: coupon.percent?.toString() ?? "",
            amountRupees: coupon.amountRupees?.toString() ?? "",
            capRupees: coupon.capRupees?.toString() ?? "",
            validFrom: istYmd(coupon.validFrom),
            validUntil: coupon.validUntil ? istYmd(coupon.validUntil) : "",
            maxUses: coupon.maxUses?.toString() ?? "",
            active: coupon.active,
          }}
          today={istYmd(new Date())}
        />
      </div>

      <Card className="mt-5">
        <CardHeader
          title="Used by"
          meta={`${payments.length} ${payments.length === 1 ? "company" : "companies"} paid with this code${
            coupon.maxUses !== null ? ` (limit ${coupon.maxUses.toLocaleString("en-IN")})` : ""
          } · ${formatPaise(given)} discount given.`}
        />
        <Table<Use>
          caption={`Paid orders that used ${coupon.code}`}
          rows={rows}
          rowKey={(r) => r.id}
          dense
          empty={<EmptyState title="Not used yet." body="Paid orders that use this code will appear here." />}
          columns={[
            { key: "company", header: "Company", rowHeader: true, render: company },
            { key: "paidAt", header: "Paid on", render: (r) => r.paidAt },
            { key: "plan", header: "Plan", render: (r) => r.plan },
            { key: "cycle", header: "Billed", render: (r) => r.cycle },
            { key: "discount", header: "Discount", numeric: true, render: (r) => r.discount },
            { key: "invoice", header: "Invoice", render: invoice },
          ]}
          renderMobileCard={(r) => (
            <div className="flex flex-col gap-1">
              <p className="font-semibold text-text-primary">{company(r)}</p>
              <p className="text-secondary text-text-secondary">
                {r.paidAt} · {r.plan}, {r.cycle.toLowerCase()} · {r.discount} off · {invoice(r)}
              </p>
            </div>
          )}
        />
      </Card>
    </>
  );
}
