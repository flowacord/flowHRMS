"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/Input";

/** Find a coupon by its code. Debounced 250 ms; the query lives in the URL (`?q=`). */
export function CouponSearch({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [value, setValue] = useState(initialQuery);

  useEffect(() => {
    if (value.trim() === initialQuery) return;
    const timer = setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString());
      if (value.trim().length >= 2) params.set("q", value.trim());
      else params.delete("q");
      const query = params.toString();
      startTransition(() => {
        router.replace(query ? `${pathname}?${query}` : pathname);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [value, initialQuery, pathname, router, searchParams]);

  return (
    <div className="w-full sm:w-72">
      <Input
        label="Search"
        type="search"
        role="searchbox"
        placeholder="Code…"
        autoComplete="off"
        spellCheck={false}
        prefix={<Search aria-hidden="true" className="size-4" />}
        helper={pending ? "Searching…" : undefined}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            setValue("");
          }
        }}
      />
    </div>
  );
}
