"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  fieldErrors,
  forgotPasswordSchema,
  newPassword,
  parseSignInIdentifier,
  PASSWORD_RULE,
  setPasswordSchema,
} from "@flowhrms/validation";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { completeSmsResetAction, requestSmsResetAction } from "@/lib/auth/password-reset-actions";

/**
 * Reset a password with an email or a mobile number.
 *
 * - An email: Supabase sends a reset link, as before. The response is the
 *   same whether or not the address is registered.
 * - A mobile number: with SMS reset on, a 6-digit code is texted and the
 *   person types it with a new password; with it off, they are told to ask
 *   their admin or HR for a link on WhatsApp. Either way the reply is the
 *   same for numbers that exist and numbers that don't.
 */

export const ASK_ADMIN = "Ask your company's admin or HR to send you a reset link on WhatsApp.";

export function ForgotPasswordForm() {
  const [pending, startTransition] = useTransition();
  const [identifier, setIdentifier] = useState("");
  const [step, setStep] = useState<"ask" | "email-sent" | "ask-admin" | "code" | "done">("ask");
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  if (step === "email-sent") {
    return (
      <Alert variant="success" title="Check your email.">
        If that address has a FlowHRMS account, a reset link is on its way. The
        link expires shortly, so use it soon.
      </Alert>
    );
  }

  if (step === "ask-admin") {
    return (
      <Alert variant="info" title={ASK_ADMIN} />
    );
  }

  if (step === "done") {
    return (
      <Alert variant="success" title="Your password is changed.">
        <Link href="/sign-in" className="text-brand-primary underline-offset-2 hover:underline">
          Sign in with your new password
        </Link>
      </Alert>
    );
  }

  if (step === "code") {
    const passwordProblem = password.length > 0 ? newPassword.safeParse(password).error?.issues[0]?.message : undefined;
    const check = setPasswordSchema.safeParse({ password, confirmPassword: confirm });
    const confirmProblem = check.success || confirm.length === 0 ? undefined : fieldErrors(check.error).confirmPassword;
    const ready = /^\d{6}$/.test(code.trim()) && check.success;
    return (
      <form
        noValidate
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          startTransition(async () => {
            const result = await completeSmsResetAction({ identifier, code: code.trim(), password });
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setStep("done");
          });
        }}
      >
        <Alert variant="info" title="Check your messages.">
          If that number has a FlowHRMS account, a 6-digit code is on its way. It works for 10 minutes.
        </Alert>
        <div className="mt-3 flex flex-col gap-1">
          <Input
            label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            error={error ?? undefined}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
          <Input
            label="New password"
            type="password"
            required
            autoComplete="new-password"
            helper={PASSWORD_RULE}
            error={passwordProblem}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Input
            label="Confirm password"
            type="password"
            required
            autoComplete="new-password"
            error={confirmProblem}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        <div className="mt-3">
          <Button
            type="submit"
            size="xl"
            loading={pending}
            disabled={!ready}
            disabledReason={!ready ? "Enter the code and a matching new password." : undefined}
          >
            Save new password
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        const parsed = parseSignInIdentifier(identifier);
        if (parsed.kind === "invalid") {
          setError("Enter a valid email address or mobile number.");
          return;
        }
        if (parsed.kind === "mobile") {
          startTransition(async () => {
            const result = await requestSmsResetAction(identifier);
            setStep(result.next === "code" ? "code" : "ask-admin");
          });
          return;
        }
        // The shared email rule (@flowhrms/validation), before any request.
        const emailCheck = forgotPasswordSchema.safeParse({ email: parsed.email });
        if (!emailCheck.success) {
          setError(emailCheck.error.issues[0]?.message ?? "Enter a valid email address.");
          return;
        }
        startTransition(async () => {
          // An address that can never receive mail (people with no email are
          // given one inside Supabase) gets the same answer, and no request.
          if (!emailCheck.data.email.endsWith(".invalid")) {
            let supabase;
            try {
              supabase = createSupabaseBrowserClient();
            } catch {
              setError("Sign-in isn't connected yet. Ask your admin.");
              return;
            }
            await supabase.auth.resetPasswordForEmail(emailCheck.data.email, {
              // `(auth)` is a route group — it adds no path segment, so the
              // page lives at /reset. Must also be in Supabase's redirect
              // allow-list for the deployed domain (DEPLOY.md).
              redirectTo: `${window.location.origin}/reset`,
            });
          }
          // Always the same outcome — never confirm whether an account exists.
          setStep("email-sent");
        });
      }}
    >
      <Input
        label="Email or mobile number"
        autoComplete="username"
        placeholder="you@company.example or 98765 43210"
        required
        error={error ?? undefined}
        value={identifier}
        onChange={(e) => setIdentifier(e.target.value)}
      />
      <div className="mt-3">
        <Button
          type="submit"
          size="xl"
          loading={pending}
          disabled={!identifier.trim()}
          disabledReason={!identifier.trim() ? "Enter your email or mobile number." : undefined}
        >
          Continue
        </Button>
      </div>
    </form>
  );
}
