"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/Input";

/**
 * Find a company as the list grows: by its name, slug, city, billing name
 * or GSTIN, or by anyone in it (name, email, mobile) — "which company is
 * this person in?" is the question support gets asked most.
 *
 * Same pattern as the employee directory search: debounced 250 ms, minimum
 * 2 characters, and the query lives in the URL (`?q=`) so a search can be
 * shared or refreshed. The page searches every status while a query is set.
 *
 * Press "/" anywhere on the page to jump to the box; Esc clears it.
 */
export function CompanySearch({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [value, setValue] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      input.current?.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="w-full sm:w-96">
      <Input
        ref={input}
        label="Search"
        type="search"
        role="searchbox"
        placeholder="Company, owner, email, mobile, GSTIN…"
        autoComplete="off"
        spellCheck={false}
        prefix={<Search aria-hidden="true" className="size-4" />}
        helper={pending ? "Searching…" : "Anyone in the company counts. Press / to search."}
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
