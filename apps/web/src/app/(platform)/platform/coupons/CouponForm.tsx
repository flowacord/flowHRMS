"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toast";
import { saveCouponAction } from "@/lib/billing/platform-actions";
import { couponInputSchema, couponRecordFromInput, describeCoupon } from "@/lib/billing/coupons";

export interface CouponDraft {
  id: string;
  code: string;
  description: string;
  kind: "PERCENT" | "FIXED";
  percent: string;
  amountRupees: string;
  capRupees: string;
  validFrom: string;
  validUntil: string;
  maxUses: string;
  active: boolean;
}

/** Create a coupon (`coupon` null) or change one. The code is fixed once created. */
export function CouponForm({ coupon, today }: { coupon: CouponDraft | null; today: string }) {
  const router = useRouter();
  const { show } = useToast();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState({
    code: coupon?.code ?? "",
    description: coupon?.description ?? "",
    kind: coupon?.kind ?? ("PERCENT" as "PERCENT" | "FIXED"),
    percent: coupon?.percent ?? "",
    amountRupees: coupon?.amountRupees ?? "",
    capRupees: coupon?.capRupees ?? "",
    validFrom: coupon?.validFrom ?? today,
    validUntil: coupon?.validUntil ?? "",
    maxUses: coupon?.maxUses ?? "",
    active: coupon?.active ?? true,
  });
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const digits = (k: "percent" | "amountRupees" | "capRupees" | "maxUses") => (e: { target: { value: string } }) =>
    set(k, e.target.value.replace(/\D/g, ""));

  // The schema refuses a field that doesn't belong to the chosen kind, so blank those before checking or saving.
  const input = {
    ...draft,
    percent: draft.kind === "PERCENT" ? draft.percent : "",
    capRupees: draft.kind === "PERCENT" ? draft.capRupees : "",
    amountRupees: draft.kind === "FIXED" ? draft.amountRupees : "",
  };
  const checked = couponInputSchema.safeParse(input);
  const preview = checked.success ? describeCoupon(couponRecordFromInput(checked.data)) : null;
  const problem = checked.success ? null : (checked.error.issues[0]?.message ?? null);

  function save() {
    startTransition(async () => {
      const r = await saveCouponAction({ ...input, id: coupon?.id });
      show({ variant: r.ok ? "success" : "error", message: r.ok ? r.message : r.error });
      if (!r.ok) return;
      if (coupon) router.refresh();
      else router.push(`/platform/coupons/${r.id}`);
    });
  }

  return (
    <Card>
      <CardHeader
        title={coupon ? coupon.code : "New coupon"}
        meta={coupon ? "Change the terms, or switch the code off." : "Companies type this code when they subscribe."}
      />
      <div className="flex max-w-[640px] flex-col gap-3">
        <Input
          label="Code"
          helper={coupon ? "Fixed once created" : "3 to 20 letters, numbers or dashes. Capitals are added for you."}
          value={draft.code}
          disabled={Boolean(coupon)}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => set("code", e.target.value.toUpperCase())}
        />
        <Input
          label="Description"
          helper="For your own reference. Companies don't see it."
          optional
          value={draft.description}
          maxLength={120}
          onChange={(e) => set("description", e.target.value)}
        />
        <Select
          label="Kind"
          value={draft.kind}
          options={[
            { value: "PERCENT", label: "Percent off" },
            { value: "FIXED", label: "Fixed amount off" },
          ]}
          onChange={(e) => set("kind", e.target.value as "PERCENT" | "FIXED")}
        />
        {draft.kind === "PERCENT" ? (
          <div className="grid grid-cols-2 gap-3">
            <Input label="Percent off" suffix="%" inputMode="numeric" value={draft.percent} onChange={digits("percent")} />
            <Input
              label="Most it can take off"
              helper="Leave empty for no limit"
              optional
              prefix="₹"
              inputMode="numeric"
              value={draft.capRupees}
              onChange={digits("capRupees")}
            />
          </div>
        ) : (
          <Input
            label="Amount off"
            helper="Whole rupees, before GST. At least ₹1 is always left to pay."
            prefix="₹"
            inputMode="numeric"
            value={draft.amountRupees}
            onChange={digits("amountRupees")}
          />
        )}
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="First day"
            type="date"
            value={draft.validFrom}
            onChange={(e) => set("validFrom", e.target.value)}
          />
          <Input
            label="Last day"
            type="date"
            helper="Leave empty for no end"
            optional
            value={draft.validUntil}
            onChange={(e) => set("validUntil", e.target.value)}
          />
        </div>
        <Input
          label="Number of companies"
          helper="The first this many companies to pay with it. Leave empty for no limit."
          optional
          inputMode="numeric"
          value={draft.maxUses}
          onChange={digits("maxUses")}
        />
        <Switch
          label="Active"
          description="Switch off to stop companies using the code. Payments already made are unaffected."
          checked={draft.active}
          onChange={(v) => set("active", v)}
        />
        <p className="text-secondary text-text-secondary" aria-live="polite">
          {preview ?? problem ?? ""}
        </p>
        <div>
          <Button onClick={save} disabled={pending || !checked.success}>
            {pending ? "Saving…" : coupon ? "Save changes" : "Create coupon"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
