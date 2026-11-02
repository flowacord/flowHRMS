"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, UserRoundCog } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { Switch } from "@/components/ui/Switch";
import { useToast } from "@/components/ui/Toast";
import { setRouteTrackingAction } from "@/lib/route/actions";

/**
 * Who's tracked: one switch per person (ROUTE-TRACKING.md §2). Each switch
 * waits for the server before it moves, and the person still has to agree
 * on their phone before anything is recorded.
 */
export function TrackedPeople({
  people,
}: {
  people: Array<{ membershipId: string; name: string; designation: string | null; enrolled: boolean }>;
}) {
  const router = useRouter();
  const { show } = useToast();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [state, setState] = useState(() => new Map(people.map((p) => [p.membershipId, p.enrolled])));
  const [pending, setPending] = useState<string | null>(null);
  const count = [...state.values()].filter(Boolean).length;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? people.filter((p) => `${p.name} ${p.designation ?? ""}`.toLowerCase().includes(q)) : people;
  }, [people, query]);

  async function flip(membershipId: string, enabled: boolean) {
    setPending(membershipId);
    const result = await setRouteTrackingAction({ membershipId, enabled });
    setPending(null);
    if (result.ok) {
      setState((m) => new Map(m).set(membershipId, enabled));
      show({ variant: "success", message: result.message });
      router.refresh();
    } else {
      show({ variant: "error", message: result.error });
    }
  }

  return (
    <>
      <Button variant="outline" leadingIcon={<UserRoundCog aria-hidden="true" className="size-4" />} onClick={() => setOpen(true)}>
        Who&apos;s tracked · {count}
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Who's tracked">
        <p className="text-secondary text-text-secondary">
          Their route is recorded from check-in to check-out, once they agree on their phone. They see their own route
          exactly as you do.
        </p>
        {people.length > 8 && (
          <label className="relative mt-4 block">
            <span className="sr-only">Find a person</span>
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-tertiary" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a person"
              className="h-11 w-full rounded-md border border-border-default bg-surface-default pr-3 pl-9 text-body text-text-primary placeholder:text-text-tertiary focus:border-border-focus focus:outline-none"
            />
          </label>
        )}
        <ul className="mt-2 divide-y divide-border-subtle">
          {shown.map((p) => (
            <li key={p.membershipId}>
              <Switch
                label={p.name}
                description={p.designation ?? undefined}
                checked={state.get(p.membershipId) ?? false}
                pending={pending === p.membershipId}
                disabled={pending !== null && pending !== p.membershipId}
                onChange={(next) => flip(p.membershipId, next)}
              />
            </li>
          ))}
          {shown.length === 0 && <li className="py-6 text-center text-secondary text-text-secondary">Nobody matches.</li>}
        </ul>
      </Drawer>
    </>
  );
}
