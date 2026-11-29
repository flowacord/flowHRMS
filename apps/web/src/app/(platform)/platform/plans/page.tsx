import type { Metadata } from "next";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { isModuleBuilt, MODULES, type ModuleKey } from "@/lib/catalog";
import { loadPlans, type PlanView } from "@/lib/billing/store";
import { neverWorthIt, priceAt, PRICE_CHECK_SIZES } from "@/lib/billing/plan-checks";
import { Alert } from "@/components/ui/Alert";
import { Card, CardHeader } from "@/components/ui/Card";
import { PlanEditor } from "./PlanEditor";

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export const metadata: Metadata = { title: "Plans" };

/**
 * What Flowacord sells. Prices and bullet points show on the website and
 * in every company's Subscription page as soon as they are saved; module
 * lists apply to a company when it pays, or when "Apply to companies" is
 * pressed here.
 *
 * Plans on sale come first, in their website order, with a comparison of
 * what each costs at a few company sizes and a warning for any plan no
 * buyer should choose (dearer at every size, no extra module). Plans no
 * longer offered sit closed at the bottom: they matter only to companies
 * already on them.
 */
export default async function PlansPage() {
  await requirePlatformAdmin();
  const [plans, counts] = await Promise.all([
    loadPlans(),
    getDb().tenant.groupBy({ by: ["billingPlanId"], where: { plan: "PAID" }, _count: true }),
  ]);
  const onPlan = new Map(counts.map((c) => [c.billingPlanId, c._count]));
  const modules = (Object.keys(MODULES) as ModuleKey[])
    .filter((k) => MODULES[k].category !== "CORE")
    .map((k) => ({
      key: k,
      name: MODULES[k].name,
      optional: MODULES[k].category === "OPTIONAL",
      built: isModuleBuilt(k),
    }));

  const onSale = plans.filter((p) => p.active);
  const hidden = plans.filter((p) => !p.active);
  const pointless = neverWorthIt(onSale);
  const editor = (p: PlanView) => (
    <PlanEditor
      key={p.id}
      plan={{
        id: p.id,
        key: p.key,
        name: p.name,
        target: p.target,
        priceMonthly: p.priceMonthly,
        priceAnnual: p.priceAnnual,
        includedEmployees: p.includedEmployees,
        extraEmployeeMonthly: p.extraEmployeeMonthly,
        extraEmployeeAnnual: p.extraEmployeeAnnual,
        modules: p.modules,
        features: p.features.map((f) => (f.strong ? `* ${f.label}` : f.label)).join("\n"),
        flagship: p.flagship,
        active: p.active,
        sortOrder: p.sortOrder,
      }}
      companies={onPlan.get(p.id) ?? 0}
      modules={modules}
    />
  );

  return (
    <>
      <h1 className="font-heading text-h1 text-text-primary">Plans</h1>
      <p className="mt-1 max-w-[720px] text-body text-text-secondary">
        A plan is a base price that covers a number of active employees, plus a price for each employee above
        that — whole rupees, before GST. Changes show on the website and in the app at once, and apply from a
        company&apos;s next payment. Paying adds a plan&apos;s modules and never switches off one a company
        already has. Notifications is always included.
      </p>
      {onSale.length > 0 && (
        <Card className="mt-5">
          <CardHeader
            title="Plans on sale, side by side"
            meta="Monthly price before GST for a company with this many active employees. The cheapest at each size is in bold."
          />
          <div className="overflow-x-auto">
            <table className="w-full text-secondary">
              <caption className="sr-only">Monthly price of each plan on sale at different company sizes</caption>
              <thead>
                <tr className="text-text-tertiary">
                  <th scope="col" className="px-2 py-1 text-left font-normal">Plan</th>
                  {PRICE_CHECK_SIZES.map((n) => (
                    <th key={n} scope="col" className="px-2 py-1 text-right font-normal tabular-nums">
                      {n} employees
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {onSale.map((p) => (
                  <tr key={p.id} className="border-t border-border-subtle">
                    <th scope="row" className="px-2 py-1 text-left font-semibold text-text-primary">
                      {p.name}
                      <span className="ml-2 font-normal text-text-tertiary">
                        {p.modules.length} {p.modules.length === 1 ? "module" : "modules"}
                      </span>
                    </th>
                    {PRICE_CHECK_SIZES.map((n) => {
                      const price = priceAt(p, n, "MONTHLY");
                      const cheapest = Math.min(...onSale.map((o) => priceAt(o, n, "MONTHLY")));
                      return (
                        <td
                          key={n}
                          className={`px-2 py-1 text-right tabular-nums ${price === cheapest ? "font-semibold text-text-primary" : "text-text-secondary"}`}
                        >
                          {rupees(price)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pointless.length > 0 && (
            <div className="mt-3">
              <Alert variant="warning" title="A plan no buyer should choose">
                <ul className="list-disc pl-5">
                  {pointless.map((line) => (
                    <li key={line}>{line}.</li>
                  ))}
                </ul>
                <p className="mt-1">Give the dearer plan modules the cheaper one lacks, or change its prices.</p>
              </Alert>
            </div>
          )}
        </Card>
      )}

      <h2 className="mt-6 font-heading text-h3 text-text-primary">On sale ({onSale.length})</h2>
      <div className="mt-3 flex flex-col gap-4">
        {onSale.map(editor)}
        <PlanEditor
          plan={null}
          companies={0}
          modules={modules}
          nextSortOrder={Math.max(0, ...plans.map((p) => p.sortOrder)) + 1}
        />
      </div>

      {hidden.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer font-heading text-h3 text-text-primary">
            Not offered to buyers ({hidden.length})
          </summary>
          <p className="mt-1 max-w-[720px] text-secondary text-text-secondary">
            Hidden from the website and the Subscription page. Companies already on one of these keep it until
            they move to a plan on sale.
          </p>
          <div className="mt-3 flex flex-col gap-4">{hidden.map(editor)}</div>
        </details>
      )}
    </>
  );
}
