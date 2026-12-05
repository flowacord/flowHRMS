"use client";

import { useId, useState } from "react";
import { MOBILE_COUNTRIES } from "@flowhrms/validation";
import { cn } from "@/lib/cn";
import { mobileInputSeed, mobileInputValue } from "./mobile-input-value";

/**
 * A mobile number: a country picker (flag, name and dial code — countries
 * not open yet are greyed out, say "Coming later" and cannot be chosen)
 * and a ten-digit field. It reports the number as E.164 ("+919876543210"),
 * or null while what is typed is not a valid number. Only the digits are
 * kept in the box; the country code is never typed.
 */
export interface MobileInputProps {
  label?: string;
  /** Called with the E.164 number, or null while it is incomplete or invalid. */
  onChange: (e164: string | null) => void;
  error?: string;
  helper?: string;
  required?: boolean;
  disabled?: boolean;
  /** The number to start with (E.164), for a field that is shown again. */
  defaultValue?: string;
}

const fieldBase =
  "rounded-input border-[1.5px] bg-surface-default text-body text-text-primary px-3 py-3 lg:py-2 " +
  "focus:border-border-focus focus:outline-none focus:[box-shadow:var(--fh-shadow-focus-ring)] " +
  "disabled:bg-surface-disabled disabled:text-text-disabled disabled:cursor-not-allowed";

export function MobileInput({ label = "Mobile number", onChange, error, helper, required, disabled, defaultValue }: MobileInputProps) {
  const uid = useId();
  const [seed] = useState(() => mobileInputSeed(defaultValue));
  const [dial, setDial] = useState(seed.dial);
  const [digits, setDigits] = useState(seed.digits);
  const border = error ? "border-status-error-fg" : "border-border-default hover:border-border-strong";
  const note = error ?? helper;

  function update(nextDial: string, nextDigits: string) {
    setDial(nextDial);
    setDigits(nextDigits);
    onChange(mobileInputValue(nextDial, nextDigits));
  }

  return (
    <div className="flex w-full max-w-[480px] flex-col">
      <label htmlFor={`${uid}-number`} className="mb-1.5 text-label text-text-primary">
        {label}
        {required && <span className="ml-1 font-normal text-text-secondary">· Required</span>}
      </label>
      <div className="flex gap-2">
        <select
          aria-label="Country"
          value={dial}
          disabled={disabled}
          onChange={(e) => update(e.target.value, digits)}
          className={cn(fieldBase, border, "w-[40%] min-w-0 shrink-0")}
        >
          {MOBILE_COUNTRIES.map((c) => (
            <option key={c.iso} value={c.dial} disabled={!c.enabled} className={c.enabled ? undefined : "text-text-disabled"}>
              {c.flag} {c.name} ({c.dial}){c.enabled ? "" : " — Coming later"}
            </option>
          ))}
        </select>
        <input
          id={`${uid}-number`}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          maxLength={10}
          placeholder="10-digit number"
          value={digits}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${uid}-note` : undefined}
          onChange={(e) => update(dial, e.target.value.replace(/\D/g, "").slice(0, 10))}
          className={cn(fieldBase, border, "min-w-0 flex-1 tabular-nums")}
        />
      </div>
      <div className="mt-0.5 flex min-h-5 items-center">
        {note && (
          <p id={`${uid}-note`} className={cn("text-caption", error ? "text-status-error-text" : "text-text-secondary")}>
            {note}
          </p>
        )}
      </div>
    </div>
  );
}
