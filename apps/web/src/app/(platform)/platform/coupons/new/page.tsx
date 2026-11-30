import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { istYmd } from "@/lib/billing/coupons";
import { CouponForm } from "../CouponForm";

export const metadata: Metadata = { title: "New coupon" };

export default async function NewCouponPage() {
  await requirePlatformAdmin();
  return (
    <>
      <Link href="/platform/coupons" className="text-secondary text-brand-primary underline-offset-2 hover:underline">
        ← Coupons
      </Link>
      <h1 className="mt-2 font-heading text-h1 text-text-primary">New coupon</h1>
      <div className="mt-5">
        <CouponForm coupon={null} today={istYmd(new Date())} />
      </div>
    </>
  );
}
