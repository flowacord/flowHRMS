"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import type { ChannelState } from "@/lib/notifications/channels";
import { saveNotificationSettingsAction } from "@/lib/settings/actions";
import {
  DEFAULT_QUIET_HOURS,
  NOTIFICATION_EVENTS,
  type NotificationPolicy,
} from "@/lib/settings/constants";

/**
 * Event × channel matrix (screen A18).
 *
 * A channel nothing delivers on renders disabled and unticked WITH ITS
 * REASON ("Not available yet"), rather than being hidden — the admin needs
 * to know it exists and why it cannot be used. What each channel really
 * does comes from lib/notifications/channels.ts, never from the flag alone.
 */
function toTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function NotificationMatrix({
  policy,
  version,
  channels,
}: {
  policy: NotificationPolicy | null;
  version: number;
  channels: ChannelState[];
}) {
  const router = useRouter();
  const { show } = useToast();
  const [pending, startTransition] = useTransition();

  const [matrix, setMatrix] = useState<Record<string, boolean>>(
    policy?.matrix ?? {},
  );
  const [quiet, setQuiet] = useState(
    policy?.quietHours ?? DEFAULT_QUIET_HOURS,
  );

  const isOn = (event: string, channel: ChannelState) => {
    if (channel.alwaysOn) return true;
    // Nothing goes out this way, whatever an earlier save ticked.
    if (!channel.delivers) return false;
    return matrix[`${event}.${channel.key}`] ?? channel.defaultOn;
  };

  /** Read out with the checkbox, so a disabled box says why. */
  const note = (channel: ChannelState) =>
    channel.alwaysOn
      ? " — always on"
      : channel.reason
        ? ` — ${channel.reason.toLowerCase()}`
        : "";

  return (
    <>
      <Card flush>
        <div className="p-5 pb-0">
          <CardHeader
            title="What gets sent, and where"
            meta={`Version ${version}`}
          />
        </div>
        {/*
          Below md: one card per event, channels stacked beneath it.
          A 6-column matrix in a horizontal scroller means the event name
          scrolls out of view while you are toggling its channels, so you
          lose track of which row you are changing — exactly the fallback
          the design system rules out (Table.tsx docblock).
        */}
        <ul className="flex flex-col gap-3 p-5 pt-0 md:hidden">
          {NOTIFICATION_EVENTS.map((event) => (
            <li
              key={event.key}
              className="rounded-surface-card border border-border-default p-4"
            >
              <p className="text-body font-medium text-text-primary">
                {event.label}
              </p>
              <div className="mt-2 flex flex-col gap-1">
                {channels.map((channel) => {
                  const locked = channel.alwaysOn || !channel.delivers;
                  return (
                    <label
                      key={channel.key}
                      className="flex min-h-11 items-center justify-between gap-3"
                    >
                      <span className="text-secondary text-text-secondary">
                        {channel.label}
                        {channel.alwaysOn && " — always on"}
                        {channel.reason && (
                          <span className="block text-caption text-text-tertiary">
                            {channel.reason}
                          </span>
                        )}
                      </span>
                      <input
                        type="checkbox"
                        className="size-5 shrink-0 accent-[var(--fh-color-brand-primary)] disabled:cursor-not-allowed"
                        checked={isOn(event.key, channel)}
                        disabled={locked}
                        aria-label={`${event.label} by ${channel.label}${note(channel)}`}
                        onChange={(e) =>
                          setMatrix((prev) => ({
                            ...prev,
                            [`${event.key}.${channel.key}`]: e.target.checked,
                          }))
                        }
                      />
                    </label>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>

        <div className="hidden p-5 pt-0 md:block">
          <table className="w-full border-collapse">
            <caption className="sr-only">
              Notification events by delivery channel
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  className="micro-label px-2 py-2 text-left text-text-tertiary"
                >
                  Event
                </th>
                {channels.map((channel) => (
                  <th
                    key={channel.key}
                    scope="col"
                    className="micro-label px-2 py-2 text-center text-text-tertiary"
                  >
                    {channel.label}
                    {channel.reason && (
                      <span className="block font-body text-caption normal-case tracking-normal text-text-tertiary">
                        {channel.reason}
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {NOTIFICATION_EVENTS.map((event) => (
                <tr key={event.key} className="border-t border-border-subtle">
                  <th
                    scope="row"
                    className="px-2 py-2.5 text-left text-body font-medium text-text-primary"
                  >
                    {event.label}
                  </th>
                  {channels.map((channel) => {
                    const locked = channel.alwaysOn || !channel.delivers;
                    return (
                      <td key={channel.key} className="px-2 py-2.5 text-center">
                        <input
                          type="checkbox"
                          className="size-5 accent-[var(--fh-color-brand-primary)] disabled:cursor-not-allowed"
                          checked={isOn(event.key, channel)}
                          disabled={locked}
                          aria-label={`${event.label} by ${channel.label}${note(channel)}`}
                          onChange={(e) =>
                            setMatrix((prev) => ({
                              ...prev,
                              [`${event.key}.${channel.key}`]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-5 pb-5 text-caption text-text-secondary">
          In-app is always on, so nothing is missed. Push reaches the phones
          of people signed in to the FlowHRMS app who allowed notifications;
          everything else that notifies someone, such as field visit updates
          and expense decisions, is pushed too. Email, SMS and WhatsApp
          aren&apos;t available yet.
        </p>
      </Card>

      <Card>
        <CardHeader
          title="Quiet hours for employees"
          meta="Push notifications wait until quiet hours end. In-app notices arrive straight away; they never wake anyone."
        />
        <Checkbox
          checked={quiet.enabled}
          onChange={(e) => setQuiet({ ...quiet, enabled: e.target.checked })}
          label="Hold notifications overnight"
        />
        {quiet.enabled && (
          <div className="mt-3 grid gap-x-6 md:grid-cols-2">
            <Input
              label="From"
              type="time"
              value={toTime(quiet.fromMinutes)}
              onChange={(e) =>
                setQuiet({ ...quiet, fromMinutes: toMinutes(e.target.value) })
              }
            />
            <Input
              label="Until"
              type="time"
              value={toTime(quiet.toMinutes)}
              onChange={(e) =>
                setQuiet({ ...quiet, toMinutes: toMinutes(e.target.value) })
              }
            />
          </div>
        )}
        <p className="mt-2 text-caption text-text-secondary">
          Push waits until quiet hours end; so will SMS and WhatsApp, when
          they are available.
        </p>

        <div className="mt-4">
          <Button
            loading={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await saveNotificationSettingsAction({
                  matrix,
                  quietHours: quiet,
                });
                if (result.ok) {
                  show({ variant: "success", message: result.message });
                  router.refresh();
                } else {
                  show({ variant: "error", message: result.error });
                }
              })
            }
          >
            Save changes
          </Button>
        </div>
      </Card>
    </>
  );
}
