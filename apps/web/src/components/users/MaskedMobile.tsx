/**
 * A person's mobile number as shown on screen: masked text only
 * ("+91 XXXXXXXX45", or "Not set"). Pass the already-masked string from
 * the server; the full number never reaches the page. A Show button for
 * people allowed to see the number is added separately.
 */
export interface MaskedMobileProps {
  /** Output of maskMobile(). */
  masked: string;
  userId?: string;
  screen?: string;
  canShow?: boolean;
}

export function MaskedMobile({ masked }: MaskedMobileProps) {
  return <span className="tabular-nums">{masked}</span>;
}
