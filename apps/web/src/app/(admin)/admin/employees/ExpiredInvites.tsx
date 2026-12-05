"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Mail, MessageCircle } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import {
  resendExpiredInvitesAction,
  sendInviteOnWhatsAppAction,
  type BulkResendRow,
} from "@/lib/invites/actions";

/**
 * "N invitations have expired → Send them all again", above the Employees
 * list, for people who can manage employees.
 *
 * Each person gets a fresh emailed link by the same rules as their own
 * Send again button. Afterwards the list offers, per person, WhatsApp
 * (opens a chat with the invitation typed out; the admin presses send) and
 * Copy link. The links exist only in that list: closing it is the same as
 * closing the panel after a single Send again.
 *
 * The page renders this whenever the viewer can manage employees, even at
 * a count of 0, and it hides itself then. Sending refreshes the page (the
 * action revalidates it), the count drops to 0, and if the page removed
 * this component the results list would vanish with it the moment it
 * appeared (owner, 29 Nov 2026) — before anyone could press WhatsApp.
 */
export function ExpiredInvites({ count }: { count: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BulkResendRow[] | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());

  function send() {
    setError(null);
    startTransition(async () => {
      const result = await resendExpiredInvitesAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setResults(result.results);
      setRemaining(result.remaining);
    });
  }

  /** No-email people: make a fresh link and open WhatsApp with it. */
  function sendOnWhatsApp(membershipId: string) {
    setError(null);
    startTransition(async () => {
      const result = await sendInviteOnWhatsAppAction(membershipId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpened((s) => new Set(s).add(membershipId));
      window.open(result.url, "_blank", "noopener,noreferrer");
    });
  }

  function close() {
    // Only now: the list must stay until the admin is done with it.
    if (results) router.refresh();
    setOpen(false);
    setResults(null);
    setError(null);
    setCopied(null);
    setOpened(new Set());
  }

  const sent = results?.filter((r) => r.sent).length ?? 0;
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

  if (count === 0 && !open) return null;

  return (
    <>
      {count > 0 && (
        <Alert
          variant="warning"
          title={`${count} ${count === 1 ? "invitation has" : "invitations have"} expired`}
          action={
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Mail aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              Send them all again
            </Button>
          }
        >
          {count === 1 ? "This person hasn't" : "These people haven't"} set up
          their account and the link no longer works. Send fresh links by email,
          then by WhatsApp too.
        </Alert>
      )}

      <Modal
        open={open}
        onClose={close}
        width="review"
        title={
          results
            ? "Fresh invitations"
            : `Send ${people(count)} a fresh invitation?`
        }
        preventEscClose={pending}
        footer={
          results ? (
            <Button onClick={close}>Done</Button>
          ) : (
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="tertiary" onClick={close} disabled={pending}>
                Not now
              </Button>
              <Button
                loading={pending}
                leadingIcon={<Mail aria-hidden="true" />}
                onClick={send}
              >
                Send {count === 1 ? "it" : `all ${count}`} again
              </Button>
            </div>
          )
        }
      >
        {!results ? (
          <div className="flex flex-col gap-3 text-body text-text-secondary">
            <p>
              Each person gets a new link by email that works once, for 7 days.
              Their old links stop working.
            </p>
            <p>
              Next you&apos;ll see a WhatsApp button for each person: it opens
              WhatsApp with the invitation typed out, and you press send.
            </p>
            {error && (
              <Alert variant="error" title="That didn't work">
                {error}
              </Alert>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-body text-text-secondary" aria-live="polite">
              Emailed {people(sent)}
              {results.length - sent > 0 &&
                `; ${results.length - sent} not emailed (reason shown)`}
              .
              {remaining > 0 &&
                ` ${people(remaining)} more still to send: press Send them all again once more.`}
            </p>
            <p className="text-secondary text-text-tertiary">
              WhatsApp opens a chat with the message ready; press send there.
              These links are shown only here.
            </p>
            <ul className="flex flex-col divide-y divide-border-subtle rounded-surface-card border border-border-default">
              {results.map((r) => (
                <li
                  key={r.membershipId}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-text-primary">
                      {r.name}
                    </p>
                    <p
                      className={
                        r.sent
                          ? "text-caption text-text-tertiary"
                          : "text-caption text-status-warning-text"
                      }
                    >
                      {r.sent ? `Emailed to ${r.email}` : r.reason}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {r.whatsappUrl && (
                      <a
                        href={r.whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() =>
                          setOpened((s) => new Set(s).add(r.membershipId))
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-button border-[1.5px] border-border-strong bg-surface-default px-2.5 text-label text-text-primary hover:bg-surface-sunken"
                      >
                        {opened.has(r.membershipId) ? (
                          <Check className="size-4" aria-hidden="true" />
                        ) : (
                          <MessageCircle
                            className="size-4"
                            aria-hidden="true"
                          />
                        )}
                        WhatsApp
                      </a>
                    )}
                    {r.whatsappAvailable && !r.whatsappUrl && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={pending}
                        leadingIcon={
                          opened.has(r.membershipId) ? (
                            <Check aria-hidden="true" />
                          ) : (
                            <MessageCircle aria-hidden="true" />
                          )
                        }
                        onClick={() => sendOnWhatsApp(r.membershipId)}
                      >
                        Send invitation on WhatsApp
                      </Button>
                    )}
                    {r.link && (
                      <Button
                        size="xs"
                        variant="tertiary"
                        leadingIcon={
                          copied === r.membershipId ? (
                            <Check aria-hidden="true" />
                          ) : (
                            <Copy aria-hidden="true" />
                          )
                        }
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(r.link!)
                            .then(() => setCopied(r.membershipId));
                        }}
                      >
                        {copied === r.membershipId ? "Copied" : "Copy link"}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </>
  );
}
