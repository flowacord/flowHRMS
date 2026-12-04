import Link from "next/link";
import { cn } from "@/lib/cn";

/** Today · Overtime — the admin attendance screens. */
export function AttendanceTabs({ current }: { current: "today" | "overtime" }) {
  const tabs = [
    { key: "today", href: "/admin/attendance", label: "Today" },
    { key: "overtime", href: "/admin/attendance/overtime", label: "Overtime" },
  ];
  return (
    <nav aria-label="Attendance" className="flex gap-1 overflow-x-auto border-b border-border-subtle">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.key === current ? "page" : undefined}
          className={cn(
            "-mb-px shrink-0 border-b-2 px-3 py-2 text-label",
            tab.key === current
              ? "border-brand-primary text-text-primary"
              : "border-transparent text-text-secondary hover:text-text-primary",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
