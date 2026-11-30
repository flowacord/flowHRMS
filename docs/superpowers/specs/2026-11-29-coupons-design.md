# Coupon codes for FlowHRMS subscriptions — design

Date: 29 Nov 2026 · Owner: Flowacord (platform owner) · Status: draft for approval

## Why

Two needs, one feature:

1. **Negotiated deals.** A company won't accept the published price; Flowacord agrees a lower one on the phone. Today there is no way to charge them that price online.
2. **Festive and launch offers** ("DIWALI25: 25% off"), open to anyone who has the code.

The owner chose coupons over a private per-company plan: one mechanism serves both needs. Accepted limitation: a coupon changes the **price**, never how many employees a plan includes.

## Goals

- Flowacord creates, edits and switches off coupon codes in the platform.
- A company's owner or admin can type a code when paying on the Subscription page and see the discount before paying.
- The discount is correct to the paisa, comes off **before GST**, and shows on the GST tax invoice as its own line.
- Flowacord can see how each coupon has been used.

## Non-goals

- Coupons locked to one company, or applied automatically. Every coupon is a code anyone who has it can use (owner, 29 Nov). For a negotiated deal, Flowacord gives that company a code with a total limit of 1.
- Coupons restricted to some plans or one billing cycle. Every coupon works on every plan on sale, monthly and yearly (owner).
- A coupon covering more than one payment. **One coupon = one payment.** Next month or next year the company needs a new code from Flowacord (owner).
- Changing included employees, the per-extra-employee price, or modules.
- Stacking: one coupon per payment.
- Coupons on "Set a paid plan by hand" (the platform's manual path, for bank transfers). Flowacord types the agreed amount there already.

## Anti-goals (a failure even if it works)

- A wrong invoice: GST computed on the wrong amount, or a discount missing from the tax invoice.
- A coupon that changes a payment already made, or an invoice already issued.
- A company charged more than the quote it saw.
- Paying blocked or confusing for someone without a coupon. Coupons are always optional.

## Decided by the owner

| Rule | Decision |
|---|---|
| Who can use a code | Anyone who has it |
| Plans and cycles | All plans on sale, monthly and yearly |
| How long a coupon's benefit lasts | The one payment it is applied to |
| Per company | Each company can use a given code once |
| Limits | Valid from / until, and an optional total number of uses ("first 100 companies") |
| Switching off | Any time; payments already made keep their discount |
| Users | A coupon never changes how many employees a plan includes |
| Stacking | One coupon per payment |

## Approaches considered

1. **Private plan per company.** The offer saved as a plan only one company sees. Handles special user counts, but it serves negotiated deals only, not festive offers. Not chosen.
2. **Special prices stored on the company.** Every place that charges or shows a price needs an exception branch, with a high risk of wrong invoices. Not chosen.
3. **Coupon codes (chosen).** A code gives a percentage or fixed ₹ discount on one payment. It serves both needs, and the plan, checkout and invoice stay as they are, with one discount step added.

## How it works

### The coupon

| Field | Notes |
|---|---|
| Code | 3–20 characters, letters, digits and hyphens. Stored upper-case; matched case-insensitively ("diwali25" = "DIWALI25"). Unique. |
| Description | Internal note, e.g. "Diwali 2026" or "Deal with GROUP G, agreed 29 Nov". Not shown to customers. |
| Discount | **Percent** (1–100) with an optional cap in ₹, or **fixed ₹** amount. |
| Valid from / until | Dates in India time; a coupon works from 00:00 IST on the first day to 23:59:59 IST on the last day. "Until" may be empty (no end). |
| Total uses | Optional. Empty = unlimited. |
| Active | On/off switch. |

**Once per company** is always on. It isn't a setting.

**Editing:** code is fixed once created. Everything else can change. A change applies to checkouts started afterwards, never to payments already made. Switching off has the same effect.

**Deleting:** not offered. A coupon that has been used is evidence for the invoices it appears on. Switch it off instead.

### The arithmetic (lib/billing/pricing.ts)

Today: `subtotal = base + extra employees × rate`, all in whole rupees; GST is 9% + 9%, or 18%, of the subtotal, which is always whole paise.

With a coupon:

1. `gross` = the subtotal as today (whole rupees).
2. `discount` (whole rupees):
   - percent: `floor(gross × percent / 100)`, then no more than the cap if one is set;
   - fixed: the amount;
   - in both cases no more than `gross − 1`, so a payment is never ₹0 (Razorpay needs a positive amount; a "100% off" coupon charges ₹1). A 100% free period isn't something this feature does; Flowacord can set a paid plan by hand for that.
3. `taxable` = `gross − discount`, whole rupees. GST is computed on `taxable` exactly as today; it stays whole paise.
4. `total` = `taxable` + GST.

`quote()` gains an optional discount input and returns `grossPaise`, `discountPaise` and the taxable `subtotalPaise`. Without a coupon, every number is identical to today. Tested: no coupon, percent, percent with cap, fixed, discount larger than gross, intra-state and inter-state GST.

### Where the customer applies it (Subscription page)

Under the plan choice, a small optional box:

```
Have a coupon?  [ DIWALI25   ] [Apply]
```

- **Apply** checks the code on the server and shows the price with the discount:

```
CORE · Yearly · 30 employees     ₹17,440
Coupon DIWALI25 (25% off)        −₹4,360
Taxable value                    ₹13,080
GST 18%                           ₹2,354.40
Total                            ₹15,434.40
```

- Changing the plan or billing cycle re-prices with the coupon still applied, if it's still valid.
- A **Remove** link takes the coupon off.
- Refusals, in plain words: "That code isn't valid." (unknown or switched off; the same message for both, so codes can't be guessed by probing) · "That code expired on 15 Nov 2026." · "That code starts on 1 Dec 2026." · "That code has been fully used." · "Your company has already used that code."
- Checking codes is rate-limited per company (e.g. 10 tries in 10 minutes), so codes can't be guessed.

### At checkout (lib/billing/actions.ts → checkout.ts)

- `startCheckoutAction` takes an optional `couponCode`. The server checks it again, from the database, at that moment, and never trusts a price from the browser. If the code has become invalid since Apply, checkout stops and says so; it never silently charges full price. If the coupon was edited between Apply and Pay and the discount is now smaller, checkout also stops and shows the new price; it never charges more than the quote the customer saw. *(Builder's call.)*
- The Razorpay order is created for the discounted total.
- The **billing_payments** row stores the coupon on the payment as it was then: `couponId`, `couponCode`, `discountPaise`, and `grossPaise`. A later edit to the coupon can't change what this payment says.
- **Reusing an open order** (idempotency.ts) must treat the coupon as part of "the same purchase". The total already differs with a discount, but the code is compared explicitly too.

### When a code counts as used

- A use is counted when the payment is **paid** (status PAID), not when checkout starts. An order abandoned before paying doesn't use up the code.
- **Once per company** and **total uses** are checked when checkout starts, counting paid payments with that coupon, plus orders the same company opened with it in the last 30 minutes. Thirty minutes is the window checkout already uses to reuse an open order (`ORDER_REUSE_MINUTES`). Unpaid orders never expire in this codebase, so counting all of them would lock a company out of a limit-1 code after one abandoned checkout. *(Builder's call.)*
- Race: two companies may start checkout at the same moment for the last use. **Builder's call, recorded here:** an order created while a use remained is honoured even if it ends up one over the limit. The amount can't change after the Razorpay order exists, and a one-in-a-hundred overrun on a promotional code costs less than a failed payment.

### The invoice (lib/billing/invoice.ts)

- The plan lines stay as today.
- A new line after them: **"Discount — coupon DIWALI25"** with a negative amount.
- Then **Taxable value**, the GST, and the total.
- `InvoiceDoc` gains `grossPaise` and `discountPaise` (optional, so invoices already issued still read). Both places that render an invoice show the discount line and "Taxable value" only when there is a discount: the web invoice page, and the mobile app's invoice at `api/v1/billing/invoices/[invoiceId]/route.ts`. GST law expects a discount allowed at the time of supply to be shown on the invoice, reducing the taxable value; that's what this does.

### Flowacord's side

**Platform → Coupons** (new item in the platform menu):

- **List:** code, discount, valid from–until, uses (paid) / limit, discount given so far (₹), active. Search by code. Newest first.
- **Create / edit form:** the fields above. A preview line such as "25% off, at most ₹2,000 · 1 Dec–31 Dec 2026 · first 100 companies · once per company".
- **A coupon's page:** every paid payment that used it (company, date, plan, discount, invoice number), and the totals.
- Every create, change and switch-off is written to the activity log (actor, before, after).

**Company page** (`/platform/companies/[id]`), Payments card: a payment that used a coupon shows "Coupon GROUPG20 −₹500".

### Data (one new table, three new columns: a database change on the live site)

- `coupons`: id, code (unique), description, kind (PERCENT | FIXED), percent, amountRupees, capRupees, validFrom, validUntil, maxUses, active, createdById, updatedById, createdAt, updatedAt.
- `billing_payments`: `couponId` (nullable, FK to coupons), `couponCode` (nullable), `discountPaise` (default 0), `grossPaise` (nullable).
- One migration, additive only: nothing existing changes or is removed. Add `coupons` to the tables in `scripts/setup-rls.ts`, the same way as the other platform-only tables.

### Release order (the database change goes first)

Prisma reads every column of `billing_payments`, and almost every billing page queries it. New code running against the old database would break the Subscription page, checkout and invoices. So, following DEPLOY.md §7b ("schema first, additive migrations") and the owner's rules (nothing pushed or applied to live without an explicit OK):

1. Build and test on a branch; merge into `main` **locally only**.
2. Show the owner the migration SQL; on their OK, apply it to the live database (`npm run db:migrate`) and run the RLS setup for the new table.
3. Only then push `main` to both remotes; Hostinger redeploys with the new code.

Until step 3 the live site runs the old code against the new schema, which is safe: every change is additive and every new column is nullable or defaulted.

## Constraints

- Next.js 16 app in `apps/web`; Prisma 7; server actions; existing UI components (`components/ui`). Read the Next.js guides in `node_modules/next/dist/docs/` before writing code (AGENTS.md).
- Money stays integer paise end to end; no floating-point money.
- Every server action checks permissions: only platform admins manage coupons; only a company's owner or admin can pay (`canManageBilling`, as today).
- The mobile app sells nothing (App Store rule 3.1.3(f)); coupons are web only.
- Line endings are CRLF in this repo.
- Tests: pricing arithmetic, coupon validity rules, idempotency with coupons, the invoice lines, and the server actions' refusals.

## Left to the builder

- Exact page layout and component structure, within the existing design system.
- File and module names (suggested: `lib/billing/coupons.ts` for the pure rules, `app/(platform)/platform/coupons/` for the pages).
- The rate-limit mechanism for code checks (reuse whatever the sign-up flow uses, if suitable).
- Wording beyond what is quoted here, in the same plain style as the rest of the app.
