"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { closeAccountAction } from "@/lib/consent/actions";

/**
 * Carry out an account-deletion request: close the account now (sign-in
 * blocked for good, unlinked from every company), erase the rest after
 * 90 days (lib/privacy/account-closure.ts). Asks first — it can't be undone.
 */
export function CloseAccountButton({ requestId, email, purgeDays }: { requestId: string; email: string; purgeDays: number }) {
  const router = useRouter();
  const { show } = useToast();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function close() {
    startTransition(async () => {
      const result = await closeAccountAction({ requestId });
      if (result.ok) {
        show({ variant: "success", message: result.message });
        setOpen(false);
        router.refresh();
      } else {
        show({ variant: "error", message: result.error });
      }
    });
  }

  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setOpen(true)}>
        Close account
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Close this account?"
        footer={
          <>
            <Button variant="tertiary" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button variant="danger" loading={pending} onClick={close}>
              Close account
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 text-body text-text-secondary">
          <p>
            <strong className="text-text-primary">{email}</strong> will never be able to sign in again, on the
            app or the website. It leaves every company it belongs to, and its phone gets no more
            notifications.
          </p>
          <p>
            Its data is kept, unlinked, for about three months, then erased automatically (within {purgeDays} days). Work records stay with
            the company under &ldquo;Deleted user&rdquo;. The request is answered and the person is emailed.
          </p>
          <p>This can&rsquo;t be undone. Run the dry run first if you haven&rsquo;t (runbook §0).</p>
        </div>
      </Modal>
    </>
  );
}
