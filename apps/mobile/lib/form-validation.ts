import { useCallback, useState } from 'react';
import { fieldErrors } from '@flowhrms/validation';

/**
 * Checking a form with the shared @flowhrms/validation schemas — the same
 * rules and messages the server applies — before anything is sent.
 */

export type FieldErrors = Record<string, string>;

type Parsed<T> =
  | { success: true; data: T }
  | { success: false; error: Parameters<typeof fieldErrors>[0] };

/**
 * Runs `schema.safeParse(values)`: the parsed (trimmed, normalised) values,
 * or the first message per field to show next to the inputs.
 */
export function validateForm<T>(
  schema: { safeParse: (values: unknown) => Parsed<T> },
  values: unknown,
): { ok: true; data: T } | { ok: false; errors: FieldErrors } {
  const parsed = schema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, errors: fieldErrors(parsed.error) };
}

/**
 * The server's per-field messages (a 400's `fieldErrors`) for the fields a
 * form shows, or null when it names none of them — the caller then shows
 * the server's overall error instead.
 */
export function shownFieldErrors(
  serverErrors: FieldErrors | undefined,
  fields: readonly string[],
): FieldErrors | null {
  if (!serverErrors) return null;
  const shown: FieldErrors = {};
  for (const f of fields) if (serverErrors[f]) shown[f] = serverErrors[f];
  return Object.keys(shown).length > 0 ? shown : null;
}

/** Per-field messages for a form; a field's message clears when it is edited. */
export function useFieldErrors() {
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = useCallback((...fields: string[]) => {
    setErrors((prev) => {
      if (!fields.some((f) => f in prev)) return prev;
      const next = { ...prev };
      for (const f of fields) delete next[f];
      return next;
    });
  }, []);
  const resetErrors = useCallback(() => setErrors({}), []);
  return { errors, setErrors, clearError, resetErrors };
}
