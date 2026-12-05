"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/Input";
import { MobileInput } from "@/components/forms/MobileInput";
import { raiseMobileChangeAction } from "@/lib/users/mobile-change/actions";
import {
  MOBILE_CHANGE_INVALID,
  MOBILE_CHANGE_REASON_MAX,
  MOBILE_CHANGE_REASON_MIN,
  MOBILE_CHANGE_REASON_NEEDED,
} from "@/lib/users/mobile-change/policy";

/**
 * "Request number change": the new number and a reason. The same form is
 * on the person's own Account page and on an employee's page for someone
 * allowed to raise it for them. The server checks everything again and its
 * error text is what is shown.
 */
export function RequestNumberChangeForm({ targetUserId }: { targetUserId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [phone, setPhone] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<{ field?: "phone" | "reason"; message: string } | null>(null);
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <Alert variant="success" title="Number change requested." live>
        It is waiting for approval. The number stays the same until then.
      </Alert>
    );
  }

  const reasonLength = reason.trim().length;

  return (
    <form
      noValidate
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        setProblem(null);
        if (!phone) return setProblem({ field: "phone", message: MOBILE_CHANGE_INVALID });
        if (reasonLength < MOBILE_CHANGE_REASON_MIN || reasonLength > MOBILE_CHANGE_REASON_MAX) {
          return setProblem({ field: "reason", message: MOBILE_CHANGE_REASON_NEEDED });
        }
        startTransition(async () => {
          const result = await raiseMobileChangeAction({ targetUserId, newPhone: phone, reason: reason.trim() });
          if (result.ok) {
            setSent(true);
            router.refresh();
          } else {
            setProblem({ message: result.error });
          }
        });
      }}
    >
      {problem && !problem.field && (
        <div className="mb-3">
          <Alert variant="error" title={problem.message} live />
        </div>
      )}
      <MobileInput
        label="New mobile number"
        required
        onChange={setPhone}
        error={problem?.field === "phone" ? problem.message : undefined}
      />
      <TextArea
        label="Reason"
        required
        maxLength={MOBILE_CHANGE_REASON_MAX}
        helper={`${MOBILE_CHANGE_REASON_MIN} to ${MOBILE_CHANGE_REASON_MAX} characters.`}
        error={problem?.field === "reason" ? problem.message : undefined}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="mt-3">
        <Button type="submit" size="lg" loading={pending} className="w-full sm:w-auto">
          Request number change
        </Button>
      </div>
    </form>
  );
}
