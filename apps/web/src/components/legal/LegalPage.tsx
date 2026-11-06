import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import {
  LEGAL_PAGES,
  REVIEW_ITEMS,
  lastUpdated,
  type LegalPageHref,
  type ReviewItem,
} from "@/lib/legal/play-pages";

/**
 * Building blocks for the long-form public pages linked from Google Play.
 * Server components only, so the pages work with JavaScript off and print
 * cleanly. Styling is the product's own tokens, the same as /privacy and
 * /terms, so all legal pages read as one set.
 */

export function LegalHero({
  eyebrow,
  title,
  lede,
  page,
}: {
  eyebrow: string;
  title: string;
  lede: ReactNode;
  /** Which page this is, so it shows its own "Last updated" date (PAGE_LAST_UPDATED). */
  page?: LegalPageHref;
}) {
  const updated = lastUpdated(page);
  return (
    <header className="flex flex-col gap-3 border-b border-border-default pb-6">
      <p className="micro-label text-brand-primary">{eyebrow}</p>
      <h1 className="font-heading text-h1 text-text-primary sm:text-display">{title}</h1>
      <p className="max-w-[62ch] text-body-lg text-text-secondary">{lede}</p>
      {updated && (
        <p className="text-caption text-text-tertiary">Last updated {updated}</p>
      )}
    </header>
  );
}

/** "On this page" — a plain list of anchors; no sticky sidebar to fight on a phone. */
export function OnThisPage({ items }: { items: Array<{ id: string; label: string }> }) {
  return (
    <nav
      aria-labelledby="on-this-page"
      className="rounded-surface-card border border-border-default bg-surface-default p-5 print:hidden"
    >
      <h2 id="on-this-page" className="micro-label text-text-tertiary">
        On this page
      </h2>
      <ol className="mt-3 grid list-decimal gap-x-8 gap-y-1.5 pl-5 text-secondary sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id} className="text-text-tertiary">
            <a
              href={`#${item.id}`}
              className="text-text-primary underline-offset-2 hover:text-brand-primary hover:underline"
            >
              {item.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function LegalSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-6 flex flex-col gap-3">
      <h2 id={`${id}-h`} className="font-heading text-h2 text-text-primary">
        {title}
      </h2>
      <div className="flex flex-col gap-3 text-body text-text-secondary">{children}</div>
    </section>
  );
}

export function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="mt-1 font-heading text-h3 text-text-primary">{children}</h3>;
}

export function List({ children, ordered = false }: { children: ReactNode; ordered?: boolean }) {
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag className={cn("flex flex-col gap-1.5 pl-5", ordered ? "list-decimal" : "list-disc")}>
      {children}
    </Tag>
  );
}

/** Inline link in body copy: underlined, because colour alone is not a cue (WCAG 1.4.1). */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  const className =
    "font-medium text-brand-primary underline underline-offset-2 hover:text-brand-primary-hover";
  if (href.startsWith("/")) {
    return (
      <Link href={href} className={className}>
        {children}
      </Link>
    );
  }
  const external = href.startsWith("http");
  return (
    <a
      href={href}
      className={className}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
      {external && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}

/**
 * A data table that scrolls sideways on a narrow screen instead of
 * squeezing. The wrapper is focusable and labelled so a keyboard user can
 * scroll it too (WCAG 2.1.1). It is `relative` so absolutely positioned
 * sr-only text in a cell stays inside the scroll box — otherwise it widens
 * the whole page on a phone.
 */
export function DataTable({
  caption,
  head,
  rows,
  minWidth = 560,
}: {
  caption: string;
  head: string[];
  rows: ReactNode[][];
  minWidth?: number;
}) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="relative overflow-x-auto rounded-md border border-border-default bg-surface-default"
    >
      <table className="w-full text-left text-secondary" style={{ minWidth }}>
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-surface-sunken">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-3 py-2.5 align-bottom font-semibold text-text-primary">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-t border-border-subtle">
              {cells.map((cell, j) =>
                j === 0 ? (
                  <th key={j} scope="row" className="px-3 py-2.5 align-top font-semibold text-text-primary">
                    {cell}
                  </th>
                ) : (
                  <td key={j} className="px-3 py-2.5 align-top text-text-secondary">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A short, emphasised fact. Text and border carry the meaning, not colour alone. */
export function Callout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-border-default border-l-4 border-l-brand-primary bg-brand-primary-subtle/50 p-4">
      <p className="font-heading text-body font-semibold text-text-primary">{title}</p>
      <div className="mt-1 flex flex-col gap-2 text-secondary text-text-secondary">{children}</div>
    </div>
  );
}

/** Headline facts in a grid of cards, for the top of a page. */
export function FactGrid({ facts }: { facts: Array<{ title: string; body: ReactNode }> }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {facts.map((f) => (
        <li
          key={f.title}
          className="rounded-surface-card border border-border-default bg-surface-default p-4 shadow-elevation-1"
        >
          <p className="font-heading text-body font-semibold text-text-primary">{f.title}</p>
          <p className="mt-1 text-secondary text-text-secondary">{f.body}</p>
        </li>
      ))}
    </ul>
  );
}

export function ButtonLink({
  href,
  children,
  variant = "primary",
}: {
  href: string;
  children: ReactNode;
  variant?: "primary" | "outline";
}) {
  const className = cn(
    "inline-flex min-h-11 items-center justify-center rounded-button px-4 py-2 text-center font-heading text-label",
    variant === "primary"
      ? "bg-brand-primary text-text-on-primary hover:bg-brand-primary-hover"
      : "border border-border-strong bg-surface-default text-text-primary hover:bg-surface-sunken",
  );
  return href.startsWith("/") ? (
    <Link href={href} className={className}>
      {children}
    </Link>
  ) : (
    <a href={href} className={className}>
      {children}
    </a>
  );
}

/** Links to the other two pages of the set. */
export function RelatedPages({ current }: { current: (typeof LEGAL_PAGES)[number]["href"] }) {
  return (
    <nav aria-labelledby="related-pages" className="border-t border-border-default pt-6 print:hidden">
      <h2 id="related-pages" className="font-heading text-h3 text-text-primary">
        Related pages
      </h2>
      <ul className="mt-3 grid gap-3 sm:grid-cols-3">
        {LEGAL_PAGES.map((p) => (
          <li key={p.href}>
            <Link
              href={p.href}
              aria-current={p.href === current ? "page" : undefined}
              className={cn(
                "flex h-full flex-col gap-1 rounded-surface-card border bg-surface-default p-4 hover:border-brand-primary",
                p.href === current ? "border-brand-primary" : "border-border-default",
              )}
            >
              <span className="font-heading text-body font-semibold text-text-primary">{p.label}</span>
              <span className="text-caption text-text-secondary">{p.blurb}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The owner's open questions. Development only: the live pages never show
 * them, and nothing on the page depends on their answers being guessed.
 */
export function ReviewPanel({ page }: { page: Exclude<ReviewItem["page"], "all"> }) {
  if (process.env.NODE_ENV === "production") return null;
  const items = REVIEW_ITEMS.filter((i) => i.page === page || i.page === "all");
  return (
    <aside
      aria-label="Owner review items"
      className="rounded-md border-2 border-dashed border-status-warning-fg bg-status-warning-bg p-4 text-status-warning-text print:hidden"
    >
      <p className="font-heading text-body font-semibold">
        Preview only — {items.length} items for the owner to confirm
      </p>
      <p className="mt-1 text-caption">
        This box is not shown on the live site. See lib/legal/play-pages.ts.
      </p>
      <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-secondary">
        {items.map((i) => (
          <li key={i.topic}>
            <strong>{i.topic}:</strong> {i.question}
          </li>
        ))}
      </ul>
    </aside>
  );
}
