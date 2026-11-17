"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Select } from "@/components/ui/Select";

export type CompanyStatusFilterValue = "active" | "suspended" | "all";

/**
 * Which companies the list shows. Active by default (no `?status`), so the
 * list opens on the companies that are using FlowHRMS; the choice lives in
 * the URL, like the branch filter, and `replace` keeps Back from walking
 * through every choice tried.
 */
export function CompanyStatusFilter({
  selected,
  counts,
}: {
  selected: CompanyStatusFilterValue;
  counts: { active: number; suspended: number; all: number };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  return (
    <div className="w-full sm:w-52">
      <Select
        label="Status"
        value={selected}
        disabled={pending}
        options={[
          { value: "active", label: `Active (${counts.active})` },
          { value: "suspended", label: `Suspended (${counts.suspended})` },
          { value: "all", label: `All companies (${counts.all})` },
        ]}
        onChange={(event) => {
          const params = new URLSearchParams(searchParams.toString());
          if (event.target.value === "active") params.delete("status");
          else params.set("status", event.target.value);
          const query = params.toString();
          startTransition(() => {
            router.replace(query ? `${pathname}?${query}` : pathname);
          });
        }}
      />
    </div>
  );
}
