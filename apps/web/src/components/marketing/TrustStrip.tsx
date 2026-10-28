import { Building2, Headphones, ShieldCheck, Users } from "lucide-react";

/**
 * The figures strip under the feature cards.
 *
 * None of these figures is verified yet, and the marketing rules forbid
 * presenting adoption or uptime statistics as fact (see the (marketing)
 * layout note, decisions D-018 and D-019). So each one carries `verified`:
 * an unverified figure is shown — clearly marked — only in development,
 * and the live site leaves it out. Supply the real figure and set
 * `verified: true` to publish it.
 */
const FIGURES = [
  { value: "500+", label: "Employees Managed", Icon: Users, verified: false },
  { value: "50+", label: "SMEs Trust Us", Icon: Building2, verified: false },
  { value: "99.9%", label: "Uptime & Reliability", Icon: ShieldCheck, verified: false },
  { value: "Dedicated", label: "Indian Support Team", Icon: Headphones, verified: false },
];

export function TrustStrip() {
  const preview = process.env.NODE_ENV !== "production";
  const shown = FIGURES.filter((f) => f.verified || preview);
  if (shown.length === 0) return null;

  return (
    <section aria-label="FlowHRMS at a glance" className="m-figures">
      <ul className="mx-auto grid max-w-[1520px] gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
        {shown.map(({ value, label, Icon, verified }) => (
          <li key={label} className="m-figure">
            <Icon aria-hidden="true" className="size-10 shrink-0 fill-[rgba(143,135,245,0.35)] text-[#9d95f7]" strokeWidth={1.8} />
            <span className="flex flex-col">
              <span className="font-[family-name:var(--m-font-head)] text-[26px] font-bold leading-tight text-white">
                {value}
              </span>
              <span className="text-[15.5px] text-[#cfcbf1]">{label}</span>
              {!verified && (
                <span className="mt-1.5 w-fit rounded-full border border-dashed border-[#f5b942] px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#f5b942]">
                  Placeholder · not published
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
