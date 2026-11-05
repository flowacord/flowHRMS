/**
 * A consent notice as the server publishes it to the app
 * (apps/web/src/lib/consent/app-notice.ts).
 */
export interface NoticeSection {
  heading: string;
  paragraphs?: string[];
  items?: string[];
  rows?: Array<[string, string]>;
}

export interface AppNotice {
  key: string;
  title: string;
  version: number;
  summary: string;
  sections: NoticeSection[];
  purposes: Array<{ key: string; label: string; required: boolean }>;
  url: string;
  issuedBy?: string;
}

/** Every required purpose ticked? */
export function allRequiredTicked(notice: AppNotice, ticked: string[]): boolean {
  return notice.purposes.every((p) => !p.required || ticked.includes(p.key));
}
