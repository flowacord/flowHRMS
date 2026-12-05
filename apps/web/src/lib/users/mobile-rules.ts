/**
 * The pattern behind the users_phone_format CHECK, as Postgres receives it.
 * Passed to SQL as a bound parameter, never written inside a JS template
 * literal, where `\+` would be cooked to `+` and break the regex.
 */
export const PHONE_FORMAT_PATTERN = "^\\+91[6-9][0-9]{9}$";
