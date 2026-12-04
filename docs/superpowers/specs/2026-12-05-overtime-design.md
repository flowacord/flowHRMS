# Overtime, after-hours watch and hours-based days: design

Approved by the owner in chat on 05-12-2026 ("build everything you have
suggested … also make the customised provision for overtime per hour rate in
the settings" and "everything that is available on the web app should be
integrated and built on the phone app also").

## 1. Why

Companies want to pay overtime only for work their boss knew about and the
system can prove happened at the workplace. Today an employee is checked out
automatically at the shift end. Anything after that is invisible, and nobody
can tell real overtime from a person who went home and came back to punch out.

Some companies also count a day by hours worked rather than by the clock. If
someone comes in an hour late and stays an hour later, the day should still
count as full.

## 2. Goals

1. **Overtime on request, with approval.** After the automatic check-out, a
   person who keeps working presses check-in again. That starts overtime and
   sends an approval request to their boss (`reportingTo`), their department
   head, HR and the owner. Any one of them can approve or reject, and the
   first decision counts. Only approved overtime is paid.
2. **After-hours watch.** After the automatic check-out the phone keeps
   recording location while the person stays inside the permitted area. It
   stops at once when they leave, and stops for everyone at the company's
   last check-out time. If they are still inside a set time after the
   check-out (the reminder delay) and haven't started overtime, they get a
   push reminder.
3. **Proof by location.** Overtime runs from the automatic check-out to the
   overtime punch-out. Only the minutes proven inside the area count:
   - minutes outside the area are taken off;
   - minutes with no location (phone off, location off) are shown as gaps,
     and the approver decides whether to count them;
   - overtime shorter than the company minimum is not overtime.
4. **Hours-based days.** A company setting, *How a day is counted*:
   - *By shift times* (today's behaviour).
   - *By hours worked*. A full day is the length of the person's shift. A
     late arrival is not penalised if made up. That person's automatic
     check-out moves to check-in plus the shift length. Overtime starts only
     after that. Days short of the hours are marked "Short".
5. **Watching the normal shift.** Each day shows the minutes the person spent
   outside the area while checked in, leaving out field-visit trips. Days
   above the company limit are flagged to managers.
6. **Overtime rate.**
   - A company rate in rupees per hour, with a different rate possible for
     particular people, all set in Attendance settings.
   - The rate is saved on each approved overtime, so a later change doesn't
     alter past pay.
   - Approved overtime is paid in payroll as an "Overtime" earning.
7. **Web and phone.** Everything is available in both the web app and the
   phone app:
   - starting and ending overtime;
   - overtime status;
   - my overtime;
   - team approvals;
   - the month summary with amounts;
   - all settings, including per-person rates;
   - the outside-area flag and the day status.

## 3. Non-goals

- Half-day rules and late-arrival cut-offs.
- More than one overtime per person per day. A second attempt is refused
  with an explanation.
- Overtime without the location check. Overtime cannot be switched on unless
  the company's Permitted-area check (`ATTENDANCE.geofence`) is on.
- Overtime after a manual check-out. A manual check-out is final; only the
  automatic one leads to the watch and to overtime.
- Overtime for owners. Owners are never tracked (`trackedRole`).
- Overtime multipliers based on salary. The rate is a flat rupees-per-hour
  figure.
- A scheduler. Everything still settles lazily, as auto check-out does today.

## 4. Anti-goals: failures even if the code "works"

- Tracking someone after they've left the workplace. The watch must stop on
  leaving, and no point recorded outside the watch rules may be kept.
- Paying for time the system can't vouch for without a person deciding to.
- Counting the same minute twice: once as normal work and again as overtime.
- Any tracking wording shown to employees beyond what already exists. The
  owner's standing rule; push texts talk about overtime, not tracking.
- Breaking existing companies. Every new setting defaults to today's
  behaviour: overtime off, day counted by shift times, no last check-out
  time, outside-area flag off.

## 5. Approaches considered

- **A. Overtime only from the overtime punch.** No after-hours data needed.
  Rejected by the owner, who wants the time before the punch counted when the
  person was there.
- **B. Track everyone until the last check-out time.** Rejected because it
  tracks people at home.
- **C. After-hours watch that stops on leaving (chosen).** Overtime runs from
  the automatic check-out, and only minutes proven inside the area count.

## 6. Design

### 6.1 Settings

All settings live in the `attendance` policy JSON, versioned by `setPolicy`.

| Field | Type, default | Rule |
|---|---|---|
| `lastCheckOutMinutes` | minutes from midnight or `null` (off) | Needs `autoCheckOut`. Any open visit, overtime included, closes at the first occurrence of this time after the day's first check-in. If that is more than `MAX_OPEN_VISIT_HOURS` after the check-in, there is no cut-off, and so no watch and no overtime for that day. |
| `dayCountedBy` | `"SHIFT"` \| `"HOURS"`, default `"SHIFT"` | |
| `overtimeEnabled` | boolean, default `false` | Needs `autoCheckOut` on, `lastCheckOutMinutes` set, and the geofence feature on. Refused with a plain message otherwise. |
| `overtimeMinimumMinutes` | 0–240, default 30 | |
| `overtimeReminderMinutes` | 5–120, default 30 | |
| `overtimeRatePerHour` | rupees, 0–100000, default 0 | |
| `outsideAlertMinutes` | 0–480, default 30 | 0 means off. |

Both writers must carry these fields. Today they rebuild the value and would
drop unknown fields:

- `saveAttendancePolicyAction` (`lib/policies/actions.ts`);
- `PUT /api/v1/attendance/rules`.

**Per-person rate.** New column `TenantMembership.overtimeRatePerHour
Decimal(10,2)?`, where null means the company rate. It is edited in the
Overtime part of Attendance settings, on both web and phone.

### 6.2 When the day ends: "personal end"

`personalEnd(checkInAt, shift, dayCountedBy)`:

- `SHIFT`: the shift end.
- `HOURS`: the later of the shift end and `checkInAt + shiftLength`.

`shiftLength` is `endMinutes - startMinutes`, wrapping past midnight.

`autoCheckOutTime` uses `personalEnd` instead of the bare shift end, adds the
existing delay, and then takes the earlier of that and the last check-out
cut-off.

The check-out time written (the visit's `checkOutAt`) is where overtime
starts (`fromAt`). No minute is counted twice.

### 6.3 Data (one additive migration)

- **New punch kind.** `enum PunchKind { REGULAR OVERTIME }` and
  `AttendancePunch.kind PunchKind @default(REGULAR)`.
  - `workedMinutes` skips OVERTIME punches.
  - Every place that maps punches for hours must pass `kind`.
- **New `OvertimeRequest` model**, one per attendance record (unique on
  `recordId`). Fields:
  - `id`, `tenantId`, `membershipId`, `recordId`, `punchId` (unique);
  - `fromAt` (the automatic check-out), `punchInAt`, `toAt?`, `closedBy?`
    (`"PERSON" | "CUTOFF"`);
  - `insideMinutes?`, `outsideMinutes?`, `unknownMinutes?`;
  - `status OvertimeStatus` (PENDING, APPROVED, REJECTED);
  - `approvedMinutes?`, `ratePerHour Decimal?`, `amount Decimal?`;
  - `decidedById?`, `decidedAt?`, `decisionReason?`;
  - `createdAt`, `updatedAt`.
  - Indexes: `(tenantId, status)` and `(tenantId, membershipId, fromAt)`.
- **New action kind.** `ActionRequestKind` gets `OVERTIME_REQUEST`.
- **Per-person rate.** `TenantMembership.overtimeRatePerHour`.
- **Security.** `overtime_requests` is added to the RLS table list in
  `scripts/setup-rls.ts`.

### 6.4 Starting overtime (check-in, web and phone)

A pure function decides the intent from:

- whether overtime is enabled;
- whether the day's last punch closed by auto check-out (`isAutoCheckedOut`);
- the time now, compared with `fromAt` and the cut-off;
- whether the day already has an overtime request;
- the location outcome.

Rules:

- The location must be INSIDE. Otherwise the check-in is refused: "You're
  not inside the work area, so overtime can't start."
- Overtime is allowed even when `multiple_punch` is off.
- The check-in creates the OVERTIME punch and the OvertimeRequest (PENDING)
  in one transaction, audits `attendance.overtime_started`, raises the
  OVERTIME_REQUEST action tile with explicit recipients, and notifies them:
  "‹Name› started overtime at 8:30 PM".
- **Recipients:** `reportingTo`, `Department.headId`, every ACTIVE member
  with role HR, and every OWNER. The person themselves is excluded.
- The server action (`checkInAction`) and the phone's
  `POST /api/v1/attendance/punch` both call the same `lib/overtime` service.
  They must not disagree.
- Without overtime, the existing "day-closed" and "new-punch" behaviour is
  unchanged.

### 6.5 Ending overtime

- **Normal check-out.** The person checks out (web action or phone punch).
  The open OVERTIME punch is closed in the usual way, then the request is
  finalised: `toAt` is set, `closedBy` is `PERSON`, and the three minute
  figures are computed from route points in `[fromAt, toAt]` (§6.7).
- **Cut-off.** Lazy settle closes an open OVERTIME punch at the cut-off,
  never at the shift end, and finalises with `closedBy` `CUTOFF`.
- **If approved while still running:** `approvedMinutes` becomes
  `insideMinutes`, or 0 if below the minimum. The rate is snapshotted and the
  amount computed.

### 6.6 Deciding

The decision uses the same conditional `updateMany` as leave ("first
decision wins").

- **Who may decide:**
  - OWNER, SUPER_ADMIN, ADMIN and HR roles, anywhere in the company;
  - the person's `reportingTo`;
  - the head of the person's department.
  - Nobody decides their own.
- **Approve.**
  - If the overtime has finished, the approver may set the minutes. The
    default is `insideMinutes`, the maximum is `toAt - fromAt`, and anything
    below the minimum is refused.
  - If it is still running, approve has no minutes. They are filled at the
    finish (§6.5).
- **Reject** needs a reason.
- **After either decision:**
  - the action tile is cleared;
  - the decision is audited;
  - the employee is notified: "Your overtime on ‹date› was approved (2:30)"
    or "… was not approved".
- **Amount** is `round(approvedMinutes / 60 × rate)` in rupees, where the
  rate is the person's override or the company rate.

### 6.7 Minutes inside the area (pure function)

`classifyPresence({ points, areas, from, to, gapMinutes = 10 })` returns
`{ insideMinutes, outsideMinutes, unknownMinutes }`. The three always add up
to `to - from`.

Rules for each point:

- A point counts as inside when `distance ≤ radiusM + min(accuracyM ?? 0,
  50)` for any of the areas.
- A point with accuracy worse than 100 m, or `isMocked`, is unknown.
- A point stands for the time from itself until the next point, for at most
  `gapMinutes`. Time beyond that, and time before the first point, is
  unknown.

The areas are the person's candidate branches, from home or roaming.

### 6.8 Server side of the watch

- **The watch window.** It runs from the auto check-out time (`fromAt`) to
  the cut-off, for a day whose last punch was closed by auto check-out, while
  overtime is on.
- **`routeStanding`.** During the window it returns `stopReason: null` and
  `watch: { recordId, until }`, unless the watch has ended. It ends when the
  two latest after-hours points are both outside, or when the window is over.
- **`ingestRoute`.** `recordFor` also accepts points inside the window and
  gives them the record's id.
- **Route analysis.** After-hours points before the overtime punch are left
  out of the day's route analysis, so maps and totals are unchanged.
- **Reminder.** While ingesting an after-hours point, if `now ≥ fromAt +
  reminder`, there's no overtime yet, the latest point is inside, and
  `policySnapshot.overtimeReminderAt` is unset, the server sends a push and
  sets the flag: "You're still at work. Start overtime if you're working
  late."
- **Who is recorded.** `routeTrackingOn` becomes `geofence && (FIELD_VISITS
  || overtimeEnabled)`. This keeps "everyone except owners, after they agreed
  to the employee notice".

### 6.9 Phone side of the watch

- `GET /route/status` gets the `watch` field.
- `syncRouteTracking` keeps recording when `watch` is present.
- The tracker already stops when the server replies `tracking: "stop"`.
- A manual check-out still stops right away.
- No new permission prompts.
- No new user-visible tracking text.

### 6.10 Hours-based days

- The check-in message for a late arrival in HOURS mode: "Late by 60 min —
  your day ends at 8:00 PM."
- **Day status** (HOURS mode only): Full when regular worked minutes reach
  the shift length, otherwise Short. It is shown on the day lists on web and
  phone.
- **Payroll late days:** in HOURS mode a late day that reached Full is not a
  late day.

### 6.11 Outside time during the normal shift

`refreshRouteDay` stores `outsideAreaMinutes` in `RouteDay.summary`, using
`classifyPresence` over the REGULAR punches minus field-visit trip windows.
Days with `outsideAreaMinutes > outsideAlertMinutes` (when the limit is not
0) show an "Outside area ‹h:mm›" flag in:

- the admin attendance day list and the employee page on web;
- the team roster on the phone.

### 6.12 Screens

**Web, admin:**

- Attendance → Overtime (`/admin/attendance/overtime`):
  - a queue of open requests with the inside, outside and gap minutes;
  - Approve (with minutes) and Reject (with reason);
  - a month summary per person: approved hours, rate, amount, total;
  - CSV export.
- Attendance settings → a new card, "Overtime and working hours": all §6.1
  fields plus the per-person rate list.

**Web, employee:** the check-in card says "Start overtime" when the intent
allows it, and shows "Overtime since 7:00 PM" while running. The Attendance
page lists my overtime with status, minutes and amount.

**Phone:**

- The attendance tab mirrors the web: the button text, overtime status, the
  day status chip and the "made up" late note.
- New screen `app/overtime.tsx`, reachable from Menu, with three tabs:
  - Mine;
  - Team approvals, for approvers;
  - Month summary with amounts, for admins.
- `attendance-rules.tsx` gets the same new settings card.
- The team roster shows the outside-area flag and the pending overtime count.

**API for the phone:**

- `GET /api/v1/overtime?view=mine|team|summary&month=YYYY-MM`.
- `PATCH /api/v1/overtime` to decide.
- `GET` and `PUT /api/v1/overtime/rates`.
- `GET /api/v1/attendance/today` adds `overtime` (state, request),
  `dayCountedBy`, `personalEndAt` and `dayStatus`.
- `/attendance/rules` adds the §6.1 fields.

### 6.13 Payroll

- `calculatePayrollLine` takes an optional `overtime: { minutes,
  amount }[]`, given as summed approved requests. It adds an EARNING line:
  `key "overtime"`, name "Overtime", basis "‹h:mm› approved overtime".
- `buildPayrollPreview` loads APPROVED requests whose `fromAt` falls in the
  period.
- PENDING requests in the period block approval, in the same way as
  undecided attendance.

## 7. Constraints

- Next.js 16: read `node_modules/next/dist/docs/` before writing routes.
- **Database:** the migration must be additive. It is applied to the live
  database only with the owner's OK, then `setup-rls.ts` is run.
- **Notification titles:** 60 characters or fewer.
- **Times:** shown in the tenant timezone.
- **Durations:** `h:mm`.
- **Money:** `formatRupees`.
- **Tests:** unit tests run offline (`npx vitest run --project unit`).
  Integration tests hit the live database and are not run without OK.
- **No pushes and no merges** without the owner's OK.

## 8. Left to the builder

- Copy and layout details that follow the existing cards.
- File splits inside `lib/overtime/`.
- How the CSV columns are named.
