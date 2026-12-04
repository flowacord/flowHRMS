"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { saveAttendancePolicyAction } from "@/lib/policies/actions";
import { saveOvertimeRatesAction } from "@/lib/overtime/rate-actions";
import type { WorkPolicy } from "@/lib/overtime/policy";

function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export interface RatePerson {
  membershipId: string;
  name: string;
  employeeCode: string | null;
  /** Rupees an hour; null = the company rate. */
  ratePerHour: number | null;
}

/** "Overtime and working hours": the day's end, overtime and its rates. */
export function OvertimeCard({
  policy,
  version,
  geofenceOn,
  people,
}: {
  policy: WorkPolicy;
  version: number;
  geofenceOn: boolean;
  people: RatePerson[];
}) {
  const router = useRouter();
  const { show } = useToast();
  const [pending, startTransition] = useTransition();
  const [ratesPending, startRates] = useTransition();

  const [dayCountedBy, setDayCountedBy] = useState(policy.dayCountedBy);
  const [lastOn, setLastOn] = useState(policy.lastCheckOutMinutes != null);
  const [lastTime, setLastTime] = useState(toTime(policy.lastCheckOutMinutes ?? 21 * 60));
  const [overtimeOn, setOvertimeOn] = useState(policy.overtimeEnabled);
  const [minimum, setMinimum] = useState(String(policy.overtimeMinimumMinutes));
  const [reminder, setReminder] = useState(String(policy.overtimeReminderMinutes));
  const [rate, setRate] = useState(String(policy.overtimeRatePerHour));
  const [outside, setOutside] = useState(String(policy.outsideAlertMinutes));

  const [search, setSearch] = useState("");
  /** What each person's box says now; absent = unchanged from the server. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q
      ? people.filter(
          (p) => p.name.toLowerCase().includes(q) || (p.employeeCode ?? "").toLowerCase().includes(q),
        )
      : people;
  }, [people, search]);

  const original = (p: RatePerson) => (p.ratePerHour == null ? "" : String(p.ratePerHour));
  const changed = people.filter((p) => drafts[p.membershipId] !== undefined && drafts[p.membershipId].trim() !== original(p));
  const badDraft = changed.some((p) => {
    const text = drafts[p.membershipId].trim();
    return text !== "" && !(Number(text) >= 0 && Number(text) <= 100000);
  });

  function saveSettings() {
    startTransition(async () => {
      const result = await saveAttendancePolicyAction({
        dayCountedBy,
        lastCheckOutMinutes: lastOn ? toMinutes(lastTime) : null,
        // Sent only when switched: re-saving the card while overtime is
        // stored on (the Permitted-area check since switched off) is not a
        // new switch-on.
        ...(overtimeOn !== policy.overtimeEnabled ? { overtimeEnabled: overtimeOn } : {}),
        overtimeMinimumMinutes: Number(minimum || 0),
        overtimeReminderMinutes: Number(reminder || 30),
        overtimeRatePerHour: Number(rate || 0),
        outsideAlertMinutes: Number(outside || 0),
      });
      if (result.ok) {
        show({ variant: "success", message: result.message });
        router.refresh();
      } else {
        show({ variant: "error", message: result.error });
      }
    });
  }

  function saveRates() {
    startRates(async () => {
      const result = await saveOvertimeRatesAction({
        rates: changed.map((p) => {
          const text = drafts[p.membershipId].trim();
          return { membershipId: p.membershipId, ratePerHour: text === "" ? null : Number(text) };
        }),
      });
      if (result.ok) {
        show({ variant: "success", message: result.message });
        setDrafts({});
        router.refresh();
      } else {
        show({ variant: "error", message: result.error });
      }
    });
  }

  return (
    <Card>
      <CardHeader title="Overtime and working hours" meta={`Version ${version}`} />
      {!geofenceOn && (
        <Alert variant="info" title="Overtime needs the Permitted-area check">
          Switch it on in Module Management to use overtime.
        </Alert>
      )}
      <div className="mt-3 flex flex-col gap-1">
        <Select
          label="How a day is counted"
          value={dayCountedBy}
          onChange={(e) => setDayCountedBy(e.target.value === "HOURS" ? "HOURS" : "SHIFT")}
          options={[
            { value: "SHIFT", label: "By shift times" },
            { value: "HOURS", label: "By hours worked" },
          ]}
          helper={
            dayCountedBy === "HOURS"
              ? "A day ends when the shift's length has been worked, or at the shift end if that is later. Someone who arrives late works the full length."
              : "A day ends at the shift end, whenever the person arrived."
          }
        />
        <div className="mt-2">
          <Checkbox
            checked={lastOn}
            onChange={(e) => setLastOn(e.target.checked)}
            label="Set a last check-out time"
            helper="Anyone still checked in then, overtime included, is checked out. It works with automatic check-out being on."
          />
        </div>
        {lastOn && (
          <Input
            label="Last check-out time"
            type="time"
            value={lastTime}
            onChange={(e) => setLastTime(e.target.value)}
          />
        )}
        <div className="mt-2">
          <Checkbox
            checked={overtimeOn}
            onChange={(e) => setOvertimeOn(e.target.checked)}
            label="Overtime"
            helper="People checked out automatically can start overtime by checking in again, until the last check-out time. Needs automatic check-out, a last check-out time and the Permitted-area check."
          />
        </div>
        {overtimeOn && (
          <>
            <Input
              label="Minimum overtime"
              type="number"
              inputMode="numeric"
              min={0}
              max={240}
              suffix="minutes"
              helper="Overtime shorter than this is not counted."
              value={minimum}
              onChange={(e) => setMinimum(e.target.value)}
            />
            <Input
              label="Reminder after"
              type="number"
              inputMode="numeric"
              min={5}
              max={120}
              suffix="minutes"
              helper="People are reminded to check out after this long in overtime."
              value={reminder}
              onChange={(e) => setReminder(e.target.value)}
            />
            <Input
              label="Rate per hour"
              type="number"
              inputMode="decimal"
              min={0}
              max={100000}
              suffix="₹"
              helper="The company rate. Set a different rate for some people below."
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </>
        )}
        <Input
          label="Flag time outside the area over"
          type="number"
          inputMode="numeric"
          min={0}
          max={480}
          suffix="minutes"
          helper="0 is off. Longer than this outside the permitted area during overtime is flagged for review."
          value={outside}
          onChange={(e) => setOutside(e.target.value)}
        />
      </div>
      <div className="mt-4">
        <Button loading={pending} onClick={saveSettings}>
          Save changes
        </Button>
      </div>

      <div className="mt-6 border-t border-border-default pt-4">
        <h3 className="font-heading text-h3 text-text-primary">Different rate for some people</h3>
        <p className="mt-1 text-secondary text-text-secondary">
          Leave a box empty to use the company rate
          {Number(rate) > 0 ? ` (₹${Number(rate)} an hour)` : ""}.
        </p>
        <div className="mt-3">
          <Input
            label="Find a person"
            placeholder="Name or employee code"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <ul className="mt-2 flex max-h-80 flex-col divide-y divide-border-default overflow-y-auto">
          {shown.map((p) => {
            const value = drafts[p.membershipId] ?? original(p);
            return (
              <li key={p.membershipId} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-body text-text-primary">{p.name}</p>
                  {p.employeeCode && <p className="text-caption text-text-secondary">{p.employeeCode}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-36">
                    <Input
                      label={`Rate for ${p.name}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100000}
                      suffix="₹ / hour"
                      placeholder="Company rate"
                      value={value}
                      onChange={(e) => setDrafts((d) => ({ ...d, [p.membershipId]: e.target.value }))}
                    />
                  </div>
                  {value !== "" && (
                    <Button
                      variant="secondary"
                      onClick={() => setDrafts((d) => ({ ...d, [p.membershipId]: "" }))}
                    >
                      Clear
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="py-3 text-secondary text-text-secondary">No one matches that.</li>
          )}
        </ul>
        <div className="mt-4">
          <Button loading={ratesPending} disabled={changed.length === 0 || badDraft} onClick={saveRates}>
            {changed.length > 0 ? `Save rates (${changed.length})` : "Save rates"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
