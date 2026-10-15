# FlowHRMS — Master Feature List & Functional Specification

**Product Name:** FlowHRMS (by Flowacord)  
**Tagline:** *Align. Accelerate. Grow.*  
**Target Market:** Indian Small & Medium Enterprises (SMEs), Field Workforce Operations, and Distributed Teams  
**Architecture:** Multi-Tenant Modular Monolith Monorepo (Next.js 16 Web + Expo React Native Mobile + Shared Domain Packages)  
**Document Version:** 1.0 (Comprehensive Monorepo Edition)  
**Status:** Canonical Reference for All Implemented, Partial, and Planned Features across Web, Mobile, and API  

---

## Table of Contents

1. [Executive Summary & System Architecture](#1-executive-summary--system-architecture)
2. [Monorepo Structure & Application Surfaces](#2-monorepo-structure--application-surfaces)
3. [Master Module Catalog & Dependency Graph](#3-master-module-catalog--dependency-graph)
4. [Roles, Permissions & Access Control Model](#4-roles-permissions--access-control-model)
5. [Detailed Functional Specifications by Module](#5-detailed-functional-specifications-by-module)
   - 5.1 [Platform Administration & Multi-Tenant Operations (`/platform`)](#51-platform-administration--multi-tenant-operations-platform)
   - 5.2 [Organisation Structure, Branches & Master Settings](#52-organisation-structure-branches--master-settings)
   - 5.3 [Employee Master & Workforce Lifecycle](#53-employee-master--workforce-lifecycle)
   - 5.4 [Attendance & Time Office (GPS Geofenced Punch)](#54-attendance--time-office-gps-geofenced-punch)
   - 5.5 [Leave Management (No-Balance Decision Model)](#55-leave-management-no-balance-decision-model)
   - 5.6 [Payroll & Compensation Inputs](#56-payroll--compensation-inputs)
   - 5.7 [Tasks & Work Delegation (Proof of Work)](#57-tasks--work-delegation-proof-of-work)
   - 5.8 [Daily Operational Reporting](#58-daily-operational-reporting)
   - 5.9 [Performance, Gamification & Peer Recognition](#59-performance-gamification--peer-recognition)
   - 5.10 [Expenses & Reimbursements](#510-expenses--reimbursements)
   - 5.11 [Field Workforce & Field Visits (Tapped Route Tracking)](#511-field-workforce--field-visits-tapped-route-tracking)
   - 5.12 [DPDP Privacy & Consent Compliance](#512-dpdp-privacy--consent-compliance)
   - 5.13 [Billing, Subscription Plans & GST Invoicing](#513-billing-subscription-plans--gst-invoicing)
   - 5.14 [Dual Notifications & Action Requests Engine](#514-dual-notifications--action-requests-engine)
   - 5.15 [Digital Employee ID Cards](#515-digital-employee-id-cards)
   - 5.16 [Public Marketing & Customer Acquisition](#516-public-marketing--customer-acquisition)
6. [Mobile Application Specification (`apps/mobile`)](#6-mobile-application-specification-appsmobile)
7. [REST API v1 Specification (`/api/v1`)](#7-rest-api-v1-specification-apiv1)
8. [Feature Flags & Configuration Matrix](#8-feature-flags--configuration-matrix)
9. [Security, Data Isolation & Hardening Controls](#9-security-data-isolation--hardening-controls)
10. [Implementation Audit & Gap Analysis (Complete vs Partial vs Excluded)](#10-implementation-audit--gap-analysis)

---

## 1. Executive Summary & System Architecture

FlowHRMS is designed to replace informal attendance, manual spreadsheets, and opaque calculations with an evidence-backed, mobile-first operating system tailored to Indian SME realities.

### Technology Stack
- **Web Application (`apps/web`):** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Lucide Icons, React Hook Form, Zod.
- **Mobile Application (`apps/mobile`):** Expo SDK 52, React Native 0.76, Expo Router, Lucide React Native, SecureStore, Expo Location, Cloudinary SDK.
- **Shared Packages (`packages/*`):** `@flowhrms/types` (shared TypeScript interfaces), `@flowhrms/validation` (shared single-source-of-truth Zod schemas).
- **Database & Persistence:** PostgreSQL via Prisma 7 with pooled connection routing (`@prisma/adapter-pg`) and Supabase integration.
- **Authentication & Security:** Supabase Auth (SSO-ready JWT/session cookies), Row Level Security (RLS) policies, SHA-256 token hashing, anti-tamper audit ledger.
- **Object Storage:** Private Supabase Storage buckets with cryptographically signed short-lived URLs (120-second validity) and Cloudinary media upload API.
- **Mapping & Geodesy:** Google Routes API (road distance computation with exponential backoff), Vincenty geodesic distance checks, Haversine circular geofencing.
- **Payment & Invoicing:** Razorpay payment orders and webhooks, automated GST-compliant invoice numbering per Indian Financial Year (e.g., `FH-2026-27-0001`).

### Architectural Principles
1. **Modular Monolith:** Strict domain boundaries (`lib/attendance`, `lib/leave`, `lib/payroll`, `lib/tasks`, `lib/expenses`, `lib/field-visits`). Business rules live in pure, testable functions without side effects (`policy.ts`, `engine.ts`).
2. **Tenant Isolation:** Every tenant row carries a foreign key `tenantId`. Server actions and API routes resolve `tenantId` exclusively from the verified user session, never from client-provided request parameters.
3. **Evidence Over Opinion:** Performance scoring, attendance exceptions, and payslip lines derive strictly from recorded timestamps, geofence coordinates, and verified audit events.
4. **No Statutory Formulas by Design (Decision D-P3-01):** FlowHRMS does not hardcode volatile statutory PF, ESI, PT, or TDS formulas. Instead, it provides flexible employer-configured formulas and rates, verified by the company accountant prior to approval lock.
5. **Privacy by Design:** Field workforce tracking records location strictly on user action taps (Going out, Reached visit, End visit, Back at office). Continuous covert location tracking is explicitly forbidden by the Product Constitution.

---

## 2. Monorepo Structure & Application Surfaces

```text
FLOWHRMS/
├── apps/
│   ├── web/                           # Next.js 16 Web Application
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── (admin)/admin/     # Tenant Administration Portal (data-surface="admin")
│   │   │   │   ├── (employee)/        # Employee Self-Service (ESS) Portal (data-surface="employee")
│   │   │   │   ├── (platform)/        # Multi-Tenant Platform Operator Area
│   │   │   │   ├── (auth)/            # Sign-in, Sign-up, Password Recovery, Invites
│   │   │   │   ├── (marketing)/       # Public Landing, Pricing, Modules, Security, Contact
│   │   │   │   ├── api/v1/            # Universal REST API for Mobile and External Integrations
│   │   │   │   └── consent/           # DPDP Privacy Notices and Consent Gate
│   │   │   ├── components/            # Design System UI components & application shells
│   │   │   ├── lib/                   # Domain logic, database clients, policies, authz guards
│   │   │   └── generated/prisma/      # Generated Prisma ORM client
│   │   ├── design/                    # Design Token source files (tokens.json)
│   │   └── scripts/                   # Platform operations and database seeders
│   └── mobile/                        # Expo React Native Mobile Application
│       ├── app/
│       │   ├── (tabs)/                # Primary Mobile Tabs (Home, Attendance, Tasks, Leave, Employees, Profile)
│       │   ├── _layout.tsx            # Root navigation stack and theme provider
│       │   └── [subscreens].tsx       # Standalone screens (Payroll, ID Card, Expenses, etc.)
│       ├── components/                # Mobile-specific UI components & brand marks
│       └── lib/                       # Mobile API services, location provider, offline sync
├── packages/
│   ├── types/                         # Shared TypeScript domain contracts
│   └── validation/                    # Shared Zod validation schemas
├── prisma/                            # Central Database Schema, migrations, seed scripts
├── docs/                              # Product Bible, Design Handoffs, Architecture Specs
└── package.json                       # Monorepo root workspace orchestration
```

### Application Surfaces
1. **Platform Operator Surface (`/platform`):** Cross-tenant SaaS back-office for Flowacord operators. Manages customer tenants, commercial plans, platform-wide lockout codes, audit streams, and support impersonation sessions.
2. **Tenant Admin Surface (`/admin`):** High-density workspace for Business Owners, Admins, HR managers, and Department Heads. Controls workforce data, daily operations, exceptions, payroll runs, settings, and compliance.
3. **Employee Self-Service Surface (ESS - Web & Mobile):** Frictionless touchpoint for workforce members to clock in, view shifts, submit proof of work, request leaves, view payslips, record field trips, and redeem rewards.
4. **Public Marketing Surface (`/`):** High-converting marketing landing pages with feature breakdowns, live interactive pricing calculator, DPDP compliance disclosures, and lead generation forms.

---

## 3. Master Module Catalog & Dependency Graph

FlowHRMS implements a 14-module catalog with explicit dependency constraints. Modules are classified into **Core** (always active), **Standard** (default workforce modules), and **Optional** (commercial add-ons).

| Module Key | Name | Category | Current Status | Hard Dependencies | Description |
|---|---|---|---|---|---|
| `EMPLOYEES` | Employee Management | STANDARD | **COMPLETE** | None | Directory, master profiles, departments, designations, documents, status lifecycle. |
| `ATTENDANCE` | Attendance & Time Office | STANDARD | **COMPLETE** | None | GPS geofenced check-in/out, shifts, exceptions, late rules, work calendar. |
| `LEAVE` | Leave Management | STANDARD | **COMPLETE** | `EMPLOYEES` | Leave requests, half-day/emergency leave, decision tiles, payroll deduction link. |
| `PAYROLL` | Payroll Inputs | STANDARD | **COMPLETE** | `EMPLOYEES`, `ATTENDANCE` | Salary structures, component rules, LOP/attendance link, run locking, payslips. |
| `TASKS` | Tasks & Work Delegation | STANDARD | **COMPLETE** | `EMPLOYEES` | Work assignments, priorities, due dates, photo/file proof, manager review board. |
| `DAILY_REPORTING` | Daily Reporting | STANDARD | **COMPLETE** | None (Dynamic) | Aggregated daily operational summary of attendance, tasks, and exceptions with CSV export. |
| `PERFORMANCE` | Performance & Leaderboard | STANDARD | **COMPLETE** | `ATTENDANCE` or `TASKS` | Gamification engine: rule-based points, streaks, badges, quests, kudos, rewards store. |
| `NOTIFICATIONS` | Notifications Engine | CORE | **COMPLETE** | None | Dual in-app delivery: notification bell (info) and action request tiles (decisions). |
| `EXPENSES` | Expenses & Reimbursements | OPTIONAL | **COMPLETE** | None | Multi-category expense claims with receipt proof, approval queue, payroll settlement seam. |
| `FIELD_VISITS` | Field Workforce & Visits | OPTIONAL | **COMPLETE** | `ATTENDANCE` | 4-tap location timeline, Google Routes distance calculation, auto travel allowance. |
| `ASSETS` | Asset Management | OPTIONAL | *Planned / Reserved* | `EMPLOYEES` | Company asset tracking, allocation, condition checks, return workflows. |
| `ANNOUNCEMENTS` | Broadcast Announcements | OPTIONAL | *Planned / Reserved* | `EMPLOYEES` | Company-wide notices, read acknowledgments, targeted team updates. |
| `APPROVALS` | Custom Workflow Approvals | OPTIONAL | *Planned / Reserved* | `EMPLOYEES` | Multi-step custom approval routing engine for non-standard company requests. |
| `GPS_TRACKING` | Live GPS Tracking | OPTIONAL | *Planned / Reserved* | `ATTENDANCE` | Reserved for future continuous field tracking (requires native app and consent updates). |

### Dependency & Gating Rules
- **Pure Dependency Enforcement:** `checkAccess` and `requireAccess` evaluate module prerequisites before authorizing any action or route. For instance, Payroll cannot be accessed unless both Employees and Attendance are enabled.
- **Graceful Navigation Adaptation:** When a module is disabled by the tenant or excluded from their subscription, it is completely removed from navigation bars (both Web and Mobile) and denied server-side.
- **Entitlement Preservation:** Upgrading or changing subscription plans never uninstalls or disables modules that a company already has configured (`applyPlanToTenant`).

---

## 4. Roles, Permissions & Access Control Model

FlowHRMS implements a 6-tier privilege hierarchy with 8 pre-configured role templates and 29 discrete permissions.

### 4.1 Privilege Hierarchy & Anti-Escalation Model
To prevent privilege escalation, no user may assign a role or grant permissions higher than their own privilege rank.

| Role Key | Role Name | Privilege Rank | Default Access Scope | Primary Purpose |
|---|---|---|---|---|
| `OWNER` | Company Owner | 5 (Maximum) | Company-wide | Full authority; sole role permitted to approve payroll and configure tenant-wide retention. |
| `SUPER_ADMIN` | Super Admin | 4 | Company-wide | Delegated general operations, role configuration, branch and module management. |
| `ADMIN` | Admin | 3 | Company-wide | Day-to-day workforce operations, employee onboarding, attendance and leave processing. |
| `HR` | HR Manager | 2 | Company-wide | Employee records, document verification, leave administration, payroll inputs review. |
| `MANAGER` | Reporting Manager | 2 | **Team / Dept Scoped** | Manages direct and indirect reports: task assignments, leave and attendance approvals. |
| `TEAM_LEADER` | Team Leader | 1 | **Team Scoped** | Assigns tasks and reviews submitted proof of work for direct team members. |
| `VIEWER` | Auditor / Viewer | 0 | **Team Scoped** | Read-only inspection of employee lists and operational reports. |
| `EMPLOYEE` | Employee | 0 | **Personal Only** | Accesses personal profile, punches attendance, submits proof, files claims and requests. |

### 4.2 Complete Permissions Catalog (29 Permissions)

| Permission Key | Display Name | Sensitive? | Built Status | Description |
|---|---|---|---|---|
| `admin.access` | Access Admin Area | No | **Active** | Grants entry into the `/admin` portal. |
| `employees.view` | View Employees | No | **Active** | View directory and employee master profiles. |
| `employees.manage` | Manage Employees | No | **Active** | Create, edit, invite, or deactivate employee records. |
| `attendance.view` | View Attendance | No | **Active** | View attendance logs, punch times, and status cards. |
| `attendance.review` | Review Attendance Exceptions | No | **Active** | Approve or reject outside-geofence and unconfirmed punches. |
| `attendance.override` | Override Attendance | **Yes** | *Reserved* | Manual adjustment of clock-in/out timestamps. |
| `leave.view` | View Leave Requests | No | **Active** | Inspect leave applications and department schedules. |
| `leave.approve` | Approve / Reject Leave | No | **Active** | Make binding decisions on leave requests (Paid / Unpaid). |
| `payroll.view` | View Salary Amounts | **Yes** | **Active** | View employee CTC, salary components, and payroll figures. |
| `payroll.edit` | Edit Salary Structures | **Yes** | **Active** | Create, update, and assign salary structures and lines. |
| `payroll.approve` | Approve & Lock Payroll | **Yes** | **Active** | Lock monthly payroll runs and generate finalized payslips. |
| `bank.view` | View Bank Details | **Yes** | **Active** | View bank account and IFSC details. |
| `bank.edit` | Edit Bank Details | **Yes** | *Reserved* | Modify bank routing and disbursement data. |
| `documents.view` | View Documents | No | **Active** | View employee submitted verification files. |
| `documents.download` | Download Documents | **Yes** | **Active** | Download sensitive employee identity documents. |
| `location.view` | View Coordinates | **Yes** | *Reserved* | View exact latitude/longitude coordinates on maps. |
| `tasks.view` | View Tasks | No | **Active** | View assigned and delegated task items. |
| `tasks.manage` | Manage Tasks | No | **Active** | Create, assign, edit, and review task proof. |
| `tasks.reassign` | Reassign Tasks | No | *Reserved* | Transfer task ownership between assignees. |
| `reports.view` | View Reports | No | **Active** | View operational dashboards and aggregated summaries. |
| `reports.export` | Export Reports | **Yes** | **Active** | Download CSV reports with formula-injection sanitization. |
| `audit.view` | View Audit Log | **Yes** | **Active** | Access the immutable system activity trail (`/admin/activity`). |
| `policy.edit` | Edit Policies & Shifts | No | **Active** | Modify shifts, grace periods, geofence radius, and work calendars. |
| `modules.manage` | Manage Modules | No | **Active** | Enable or disable tenant modules and feature switches. |
| `roles.manage` | Manage Roles | No | **Active** | Configure role templates and permission matrices. |
| `settings.manage` | Manage Company Settings | No | **Active** | Edit company profile, legal entity details, and branches. |
| `expenses.view` | View Expense Claims | No | **Active** | Inspect expense reimbursement claims. |
| `expenses.approve` | Approve & Settle Expenses | No | **Active** | Approve expense receipts and mark claims settled. |
| `fieldvisits.view` | View All Field Visits | **Yes** | **Active** | Cross-departmental visibility into field workforce trips and legs. |

### 4.3 Immutable Security Guardrails
1. **Self-Approval Prohibition:** No user (including Admins and Managers) may approve their own leave request, attendance exception, task proof, or expense claim. The only exception is the Company Owner when acting as the final terminal decider.
2. **Last Owner Protection:** The system strictly refuses deactivation, suspension, or role demotion of the final remaining `OWNER` in a tenant.
3. **Downward Delegation Only:** Administrators cannot modify or demote users holding a privilege rank equal to or greater than their own.
4. **Record Scope Isolation:** Managers, Team Leaders, and Viewers can only view and act on records belonging to their explicit reporting tree (direct and indirect reports) or the department they head.

---

## 5. Detailed Functional Specifications by Module

### 5.1 Platform Administration & Multi-Tenant Operations (`/platform`)
The platform console enables Flowacord engineers and operations teams to administer SaaS tenants without direct database intervention.

- **Prisma Models:** `PlatformSetting`, `PlatformActionCode`, `PlatformError`, `PlatformBackup`, `SupportSession`, `DemoRequest`.
- **Core Capabilities:**
  - **Company Lifecycle Management:** View all registered companies, membership counts, subscription tiers, and operational states (`ACTIVE`, `SUSPENDED`, `ARCHIVED`).
  - **Zero-Downtime Tenant Creation:** Form to provision a customer workspace (`/platform/companies/new`), creating the tenant root, default branches, default shifts, admin roles, and dispatching an owner invitation link.
  - **Module Entitlement Overrides (`allowedByPlatform`):** Granular toggles to grant or restrict specific modules (e.g., enable Field Visits or Expenses for a beta customer) irrespective of their base plan.
  - **Emergency Lockout Codes:** Mechanism to generate short-lived cryptographic authorization codes (`PlatformActionCode`) to execute destructive or sensitive actions (tenant suspension, data purge).
  - **Support Impersonation Sessions:** Read/write support sessions logged under a dedicated `supportOfUserId` identity, preserving exact audit evidence that modifications were made by Flowacord staff.
  - **Enquiry Management:** Inbox for demo requests and contact submissions (`DemoRequest`) with state tracking (`NEW`, `CONTACTED`, `CONVERTED`, `CLOSED`).
  - **Encrypted Database Backups:** Automated GPG-encrypted pg_dump backups dispatched to Google Drive with weekly restore rehearsals (`PlatformBackup`).

### 5.2 Organisation Structure, Branches & Master Settings
Centralized master data management for multi-branch organizations.

- **Prisma Models:** `Tenant`, `Branch`, `Department`, `Designation`, `Shift`, `TenantPolicy`.
- **Core Capabilities:**
  - **Multi-Branch Geofencing:** Manage physical offices, retail outlets, or factory locations. Each branch defines `latitude`, `longitude`, and `radiusM` (geofence radius in meters, default 100m).
  - **Branch-Specific Policies:** Control whether employees can check in only at their designated home branch or at any registered company location (`any_branch_check_in`).
  - **Department Hierarchy:** Multi-tier departments with assigned department heads. Department heads automatically receive decision tiles for leave and attendance exceptions raised by department members.
  - **Designation & Access Level Mapping:** Standardized job titles linked to organizational levels and recommended role templates.
  - **Configurable Work Shifts:** Shift start time, shift end time, grace minutes (default 15 minutes), half-day threshold, and overnight span support (shifts extending up to 18 hours across midnight).
  - **Company Work Calendar:** Master calendar defining standard weekly offs (e.g., alternating Saturdays, all Sundays) and mandatory national/state holidays.

### 5.3 Employee Master & Workforce Lifecycle
Complete management of the employee record from invitation to exit.

- **Prisma Models:** `TenantMembership`, `User`, `EmployeeInvite`, `EmployeeDocument`.
- **Core Capabilities:**
  - **Employee Directory:** Searchable directory with real-time filtering by branch, department, designation, and employment status.
  - **Onboarding & Invitations:** Add employees with basic details (Name, Mobile, Email, Role, Branch, Shift). Generates a cryptographically secure token (`EmployeeInvite`) delivered via email or copyable link.
  - **Lifecycle Statuses:** `ACTIVE` (standard active member), `INVITED` (awaiting initial login), `SUSPENDED` (temporary access freeze, sessions revoked), and `DEACTIVATED` (formal exit).
  - **Terminal Deactivation:** Records deactivation reason and timestamp. Immediately terminates all active Supabase sessions. Historical attendance, tasks, and payslips remain preserved as legal evidence.
  - **Secure Document Vault:** Upload and storage of identity proofs (Aadhaar, PAN, Passport, Education, Driving License). Files stored in private Supabase Storage (`employee-documents/{tenantId}/{membershipId}/...`). Admin verification workflow (Verify / Reject with notes). Temporary access via 120-second signed URLs.
  - **Manager Hierarchy:** Recursive reporting line tracking (`reportingToId`). Prevents cyclical reporting loops (e.g., A reports to B reports to A).

### 5.4 Attendance & Time Office (GPS Geofenced Punch)
High-integrity attendance tracking built for mobile and desktop browsers without requiring hardware biometric clocks.

- **Prisma Models:** `AttendanceRecord`, `AttendancePunch`.
- **Core Capabilities:**
  - **Geofenced Check-In & Check-Out:** Single-tap punch card capturing client coordinates and browser timestamp.
  - **Haversine Geofence Verification:** Evaluates location against the employee's assigned branch or all company branches.
    - If distance $\le$ `radiusM`: Status marked `CONFIRMED`.
    - If distance $>$ `radiusM`: Status marked `OUTSIDE_AREA`. Requires the employee to enter a mandatory reason.
    - If accuracy $>$ 200m: Status marked `UNCONFIRMED` to prevent GPS spoofing.
  - **Exception Review Queue:** Outside-area and unconfirmed punches automatically generate Action Request tiles for managers. Approving confirms the punch; rejecting marks the day as absent.
  - **Authoritative Server Timestamps:** Clock time is recorded using PostgreSQL server time, completely preventing tampering with local device clocks.
  - **Late Mark Calculations:** Automatically flags punches occurring after `shiftStart + graceMinutes`. Computes late minutes and feeds payroll deductions.
  - **Shift Overnight Spanning:** Full support for night shifts (e.g., 8:00 PM to 5:00 AM) grouping check-in and check-out into a single logical working day.
  - **Offline Punch Queue:** PWA and mobile client queue punches in local IndexedDB/SecureStore when network drops, syncing automatically when connectivity resumes with clock-skew detection.

### 5.5 Leave Management (No-Balance Decision Model)
A pragmatic, friction-free leave system tailored for fast-moving businesses.

- **Prisma Models:** `LeaveRequest`.
- **Core Capabilities:**
  - **Leave Categories:** `FULL_DAY`, `HALF_DAY` (with `FIRST_HALF` or `SECOND_HALF` selector), and `EMERGENCY`.
  - **No-Balance Decision Model:** Avoids complex, error-prone accrual accounting. Employees apply for leave; approvers make a conscious decision on the Action Request tile: **"Approve as Paid"** or **"Approve as Unpaid"**.
  - **Overlap & Duplicate Prevention:** Pure policy check rejects overlapping leave requests for the same employee across active dates.
  - **Calendar Disruption Warnings:** Displays co-worker leave overlaps on the decision card so managers can assess operational staffing before approving.
  - **Automatic Payroll Impact:** Approved unpaid leaves automatically feed into the payroll calculation engine as Loss of Pay (LOP) days.

### 5.6 Payroll & Compensation Inputs
Transparent, auditable compensation processing designed to deliver clear payslips without legal statutory overreach.

- **Prisma Models:** `SalaryComponent`, `SalaryStructure`, `SalaryStructureLine`, `PayrollRun`, `PayrollLine`, `PayrollAdjustment`.
- **Core Capabilities:**
  - **Salary Component Master:** Define tenant-specific earnings (Basic, HRA, Conveyance, Special Allowance) and deductions (Uniform, Loan Recovery, Advance, Welfare). Components can be fixed amounts or percentage-based.
  - **Effective-Dated Salary Structures:** Assign personalized CTC structures to employees with historical revision tracking.
  - **Attendance-Linked Deduction Engine:** Pure calculation engine (`engine.ts`) computes:
    $$\text{Payable Days} = \text{Calendar Days} - \text{LOP Days} - \text{Unexcused Absent Days}$$
    $$\text{Net Pay} = \sum \text{Earned Earnings} - \sum \text{Calculated Deductions} - \text{Late Penalties} + \text{Settled Expenses}$$
  - **Payroll Run Cycle & Lock:** Monthly batch run (`DRAFT` $\to$ `CALCULATING` $\to$ `REVIEW` $\to$ `LOCKED`). Once locked, no numbers can be modified without an explicit unlock audit event.
  - **Accountant Sign-Off Gate:** Requires an explicit checkbox confirmation: *"I have verified these calculations with our qualified accountant/tax advisor."*
  - **Itemized Payslip Generation:** Detailed digital payslips showing formula breakdown, present days, LOP days, earnings, deductions, and net transfer amount. Available on Web and Mobile.

### 5.7 Tasks & Work Delegation (Proof of Work)
Operational work management linking daily assignments with verifiable proof.

- **Prisma Models:** `Task`, `TaskProof`, `ProofFile`.
- **Core Capabilities:**
  - **Task Delegation:** Managers create tasks specifying title, description, priority (`LOW`, `MEDIUM`, `HIGH`, `URGENT`), optional due date/time, and single assignee.
  - **Lifecycle States:** `PENDING` $\to$ `IN_PROGRESS` $\to$ `IN_REVIEW` $\to$ `COMPLETED` (or `REJECTED`).
  - **Verifiable Proof Requirements:** Tasks can enforce mandatory proof before completion:
    - `PHOTO`: Real-time photo capture (e.g., completed store display, cleaned facility).
    - `FILE`: Document or spreadsheet attachment.
    - `NOTE`: Written completion report.
  - **Review & Verification Tile:** Submitted proof generates a decision tile for the delegator. Approving completes the task; rejecting returns it to `IN_PROGRESS` with feedback.
  - **Performance Point Tie-in:** Completing verified tasks on time awards points to the assignee's gamification profile.

### 5.8 Daily Operational Reporting
Real-time visibility into workforce distribution and daily completion rates.

- **Core Capabilities:**
  - **Executive Daily Pulse:** Single-page dashboard summarizing today's attendance (Present, Late, Absent, On Leave, Outside Geofence), task completion percentage, and active exceptions.
  - **Department & Branch Breakdown:** Filterable summary tables showing attendance and operational output across different locations.
  - **Formula-Injection Safe CSV Export:** Export daily reports with automatic RFC 4180 escaping and prefixing of dangerous characters (`=`, `+`, `-`, `@`) with single quotes to prevent spreadsheet formula injection.

### 5.9 Performance, Gamification & Peer Recognition
An objective, evidence-based motivation system that rewards consistent reliability without subjective managerial bias.

- **Prisma Models:** `PerformanceEvent`, `EmployeeBadge`, `PerformanceBoost`, `Reward`, `RewardRedemption`, `Kudos`.
- **Core Capabilities:**
  - **Deterministic Point Sources (No Manual Point Entry):**
    - On-Time Check-In: Points awarded for punctual arrival.
    - Task Completion: Points awarded for completing verified tasks before due dates.
    - Planned Leave Notice: Points awarded when applying for leave $\ge 3$ days in advance.
    - Onboarding Completion: Points awarded upon completing profile and uploading documents.
    - Work Anniversary: Points awarded on service anniversary milestones.
  - **Reliability Streaks & Badges:** Tracks consecutive days of on-time attendance and prompt task turnaround. Unlocks visual badges (e.g., "Early Bird", "Ironclad Reliability").
  - **Active Quests:** Weekly operational challenges (e.g., "Complete 5 high-priority tasks this week") granting bonus point multipliers.
  - **Transparent Leaderboard:** Company-wide and department-wide rankings resetting monthly or seasonally.
  - **Peer-to-Peer Kudos:** Employees can send monthly recognition badges to colleagues with personalized appreciation messages. Enforces monthly allocation quotas per user.
  - **Rewards Redemption Store:** Tenant admins define tangible perks (e.g., Gift Cards, Company Swag, Extra Half-Day Off). Employees redeem accumulated points through an audited redemption workflow.

### 5.10 Expenses & Reimbursements
Transparent business expense reporting with direct receipt verification and payroll integration.

- **Prisma Models:** `ExpenseClaim`, `ExpenseReceipt`, `ExpenseClaimTransition`, `ExpenseSettlement`, `ExpenseCounter`.
- **Core Capabilities:**
  - **Expense Category Rules:** Pre-configured categories (Travel, Food & Meals, Office Supplies, Client Entertainment, Fuel, Lodging) with configurable spend caps.
  - **Receipt Uploads:** Upload multiple image or PDF receipts per claim. Stored in private Supabase Storage buckets with audit-logged view URLs.
  - **Single-Level Decision Routing:** Claims route directly to authorized managers or admins via Action Request tiles. Approvers can approve, reject, or request adjustments.
  - **Dual Settlement Seam:**
    - *Via Payroll:* Approved claims are bundled into the employee's next monthly payroll run as a non-taxable reimbursement line.
    - *Outside Payroll:* Finance marks claims as settled via direct bank transfer or cash with reference transaction ID tracking.
  - **Audit Trail:** Complete state transition history (`DRAFT` $\to$ `SUBMITTED` $\to$ `APPROVED` $\to$ `SETTLED`).

### 5.11 Field Workforce & Field Visits (Tapped Route Tracking)
Tailored for sales executives, delivery personnel, and field service technicians.

- **Prisma Models:** `FieldTrip`, `FieldVisit`, `FieldLeg`, `FieldPlace`, `FieldConveyance`.
- **Core Capabilities:**
  - **Strict Tapped-Location Privacy:** Records GPS coordinates strictly at 4 explicit user taps:
    1. *Going Out:* Starts the field trip from an office branch.
    2. *Reached Visit:* Marks arrival at a client location with optional photo and notes.
    3. *End Visit:* Marks conclusion of the client meeting.
    4. *Back at Office:* Concludes the trip upon returning to home base.
  - **Road Distance Calculation:** Automatically queries Google Routes API between tapped waypoints, computing exact driving distance and duration.
  - **Automated Travel Allowance Claim:** Monthly aggregation of approved travel distance, multiplying kilometers by company-defined rate-per-km to automatically generate an expense claim.
  - **Manager Team Map:** Visual inspection of field visit completion, client notes, and visit durations for direct reports.

### 5.12 DPDP Privacy & Consent Compliance
Built from the ground up to comply with India's Digital Personal Data Protection (DPDP) Act 2023.

- **Prisma Models:** `ConsentNotice`, `ConsentRecord`, `DataRequest`.
- **Core Capabilities:**
  - **Granular, Versioned Consent Notices:** Separate consent items for Attendance Geolocation, Document Storage, and Field Visit Tracking.
  - **Pre-Login Consent Gate:** Enforces explicit acceptance of updated consent terms before granting access to mobile or web workspaces.
  - **Unambiguous Withdrawal Mechanism:** Employees can withdraw non-essential consents through Account settings. Withdrawing attendance consent gracefully reverts the user to manual review.
  - **Data Subject Rights Workflow:** Built-in portal for employees to file Data Requests (`EXPORT`, `CORRECTION`, `ERASURE`). Platform admins process requests within statutory response timelines.

### 5.13 Billing, Subscription Plans & GST Invoicing
Complete monetization engine for B2B SaaS operations in India.

- **Prisma Models:** `BillingPlan`, `BillingPayment`, `InvoiceCounter`.
- **Core Capabilities:**
  - **Three Standard Tiers:**
    - **Core:** ₹1,499/mo (includes 25 active employees, +₹49/extra employee/mo).
    - **Pro:** ₹2,999/mo (includes 50 active employees, +₹59/extra employee/mo).
    - **Business:** ₹6,999/mo (includes 100 active employees, +₹49/extra employee/mo).
  - **Self-Serve 30-Day Trial:** Instant trial provisioning with 10 included employee seats.
  - **Automated Razorpay Checkout:** Inbound webhook processing (`payment.captured`) with HMAC signature verification and idempotency keys.
  - **GST-Compliant Tax Invoices:** Generates immutable invoices calculating CGST (9%) + SGST (9%) for intra-state or IGST (18%) for inter-state transactions. Sequential numbering per Indian Financial Year (e.g., `FH-2026-27-0042`).

### 5.14 Dual Notifications & Action Requests Engine
A critical user experience design pattern separating general information from urgent operational bottlenecks.

- **Prisma Models:** `Notification`, `ActionRequest`, `ActionRequestRecipient`.
- **Core Capabilities:**
  - **The Notification Bell (Informational):** For events that do not require an immediate decision (e.g., "Your leave request was approved", "Task assigned to you", "New payslip available"). Clears when clicked or marked read.
  - **The Action Request Tile (Decision Demanded):** Prominent dashboard tiles for actions requiring managerial judgment (Leave approval, Attendance exception, Task proof review, Field trip sign-off, Expense claim).
  - **Non-Modal Design:** Action tiles sit on the dashboard without blocking user workflow.
  - **Resolution Dismissal:** Action tiles cannot be dismissed simply by reading; they clear only when a binding decision (`APPROVED` or `REJECTED`) is recorded.

### 5.15 Digital Employee ID Cards
Modern, verifiable digital identity cards replacing lost physical plastic badges.

- **Core Capabilities:**
  - **Dynamic Card Rendering:** Displays company logo, employee photo, full name, employee ID, designation, department, blood group, emergency contact, and joining date.
  - **Embedded Verification QR Code:** QR code encodes a signed verification URL allowing third parties or security guards to verify active employment status without database access.
  - **Code 128 Barcode:** Renders employee code in standard barcode format for physical optical scanners.
  - **Export & Print Ready:** High-resolution vector layout optimized for mobile screen display or A4 / CR80 plastic card printing.

### 5.16 Public Marketing & Customer Acquisition
SEO-optimized public marketing pages built with modern aesthetic styling.

- **Routes:** `/` (Hero & Value Proposition), `/pricing` (Interactive Tier Calculator), `/modules` (Module Comparison), `/security` (Compliance & Encryption Architecture), `/contact` (Lead Capture).
- **Core Capabilities:**
  - **Interactive Pricing Calculator:** Dynamic slider for employee headcount computing monthly and annual savings.
  - **Transparent Scope Disclosures:** Explicitly lists what is included versus what is excluded to prevent misleading sales expectations.
  - **Lead Capture Form:** Frictionless demo request form with zero cross-site trackers or profiling cookies.

---

## 6. Mobile Application Specification (`apps/mobile`)

The mobile application is a high-performance Expo React Native app providing seamless access to daily HR operations on Android and iOS devices.

### 6.1 Architecture & Setup
- **Framework:** Expo SDK 52 with Expo Router (File-based navigation).
- **Bundler:** Monorepo-aware Metro bundler (`metro.config.js`) resolving shared packages (`@flowhrms/types`, `@flowhrms/validation`).
- **Storage:** Secure storage for auth tokens via `expo-secure-store` and cached offline queues.
- **Hardware Integrations:** `expo-location` (GPS coordinates & accuracy), `expo-image-picker` / Camera (proof of work and receipts), `expo-file-system` (payslip PDF downloads).

### 6.2 Screen & Tab Inventory

| Route Path | Screen Title | Primary User Flow & Capabilities |
|---|---|---|
| `(tabs)/index.tsx` | Dashboard / Home | Real-time punch status, daily metrics grid, active assigned tasks, pending action requests, notification counter. |
| `(tabs)/attendance.tsx` | Attendance Clock | Live GPS geofenced punch button, accuracy indicator, current shift timeline, monthly punch log calendar, outside-area reason modal. |
| `(tabs)/tasks.tsx` | Work & Tasks | Tabbed task board (Pending, In Progress, Review, Completed), task creation, camera photo proof capture, file attachment, status progression. |
| `(tabs)/leave.tsx` | Leave Requests | Leave balance summary, new application form (Full/Half day selector, reason), historical request status tracking, cancel pending request. |
| `(tabs)/employees.tsx` | Directory | Team directory, instant search, branch filtering, tap to view employee profile, designation, and reporting manager. |
| `(tabs)/profile.tsx` | My Profile | Employee personal information, job title, department, shift timings, assigned branch, and quick link to Digital ID card. |
| `(tabs)/menu.tsx` | More Features | Grid navigation hub linking to sub-modules (Payroll, Payslips, Documents, Reports, Expenses, Settings). |
| `id-card.tsx` | Digital ID Card | Full-screen interactive employee ID card with flipping animation, dynamic QR verification code, barcode, and share action. |
| `payslips.tsx` | Payslip Viewer | Monthly payslip list, itemized earnings and deductions breakdown, take-home net pay highlight, PDF download handler. |
| `documents.tsx` | Document Vault | List of verification documents, upload photo from camera or gallery, verification status badge (Pending, Verified, Rejected). |
| `payroll.tsx` | Payroll Overview | Admin/HR overview of current monthly payroll run status, total disbursement, and pending review counts. |
| `departments.tsx` | Departments | Admin view of department roster, headcount per department, and assigned department heads. |
| `designations.tsx` | Designations | Master list of company designations and hierarchy rankings. |
| `attendance-rules.tsx` | Shift & Rules | Inspection of shift schedules, grace periods, and geofence radius settings. |
| `company-settings.tsx` | Company Profile | Workspace details, primary branch, legal business name, and GSTIN. |
| `subscription.tsx` | My Subscription | Active plan details, included seat utilization, renewal date, and upgrade options. |
| `activity-log.tsx` | Activity Stream | Live audit log stream showing recent company administrative events. |
| `daily-report.tsx` | Daily Operations | Summary of today's attendance figures, absent counts, and operational completion rates. |
| `reports.tsx` | Report Center | Quick report exports for attendance and tasks. |
| `module-management.tsx`| Module Toggles | Admin toggles for tenant-level module enablement. |
| `access-levels.tsx` | Role Permissions | Inspection of permissions granted to the user's role. |
| `account.tsx` | Account Settings | Change password, update phone number, view consent notices, and sign out. |
| `consent.tsx` | Privacy Consent | Mandatory DPDP consent acceptance screen presented upon policy updates. |
| `login.tsx` | Mobile Login | Clean, branded mobile authentication with email & password, remember me, and error recovery. |

---

## 7. REST API v1 Specification (`/api/v1`)

FlowHRMS provides a unified, session-authenticated REST API consumed by the Expo mobile app and available for third-party integrations.

| Endpoint URI | Method | Auth Required | Permissions / Scope | Description |
|---|---|---|---|---|
| `/api/v1/auth/sign-in` | `POST` | Public | None | Authenticates user with email & password; returns session token and active membership. |
| `/api/v1/auth/sign-up` | `POST` | Public | None | Self-serve company registration; provisions tenant, default branches, and owner account. |
| `/api/v1/attendance/today` | `GET` | Authenticated | Personal | Fetches today's attendance record, punch times, current shift, and geofence boundary. |
| `/api/v1/attendance/punch` | `POST` | Authenticated | Personal | Records punch-in or punch-out with latitude, longitude, accuracy, and optional reason. |
| `/api/v1/attendance/branch` | `GET` | Authenticated | Personal | Returns coordinates and radius of permitted check-in branches for the user. |
| `/api/v1/attendance/rules` | `GET` | Authenticated | `attendance.view` | Retrieves shift rules, grace minutes, and geofence parameters. |
| `/api/v1/leave` | `GET` | Authenticated | Personal / Team | Lists leave requests (filtered by personal history or manager's approval queue). |
| `/api/v1/leave` | `POST` | Authenticated | Personal | Submits a new leave request (Full Day, Half Day, Emergency) with date range and reason. |
| `/api/v1/tasks` | `GET` | Authenticated | Personal / Team | Fetches task list filtered by status (`PENDING`, `IN_PROGRESS`, `IN_REVIEW`, `COMPLETED`). |
| `/api/v1/tasks` | `POST` | Authenticated | `tasks.manage` | Creates a new task assignment with priority, due date, and proof requirement. |
| `/api/v1/tasks` | `PATCH` | Authenticated | Personal / Manager | Updates task state or submits proof of work (photo URL, notes, file attachment). |
| `/api/v1/employees` | `GET` | Authenticated | `employees.view` | Retrieves employee directory with search, branch filter, and department breakdown. |
| `/api/v1/employees` | `POST` | Authenticated | `employees.manage` | Creates a new employee record and dispatches an invitation link. |
| `/api/v1/documents` | `GET` | Authenticated | Personal / HR | Fetches uploaded verification documents and verification statuses. |
| `/api/v1/documents` | `POST` | Authenticated | Personal / HR | Registers an uploaded document record with storage path and document type. |
| `/api/v1/payslips` | `GET` | Authenticated | Personal | Fetches published payslips for the authenticated employee. |
| `/api/v1/payslips/download`| `GET` | Authenticated | Personal | Generates a printable / downloadable PDF stream of the selected payslip. |
| `/api/v1/payroll` | `GET` | Authenticated | `payroll.view` | Retrieves active payroll run summary, line items, and component breakdowns. |
| `/api/v1/payroll/export` | `GET` | Authenticated | `payroll.view` | Exports payroll summary as a sanitized CSV spreadsheet. |
| `/api/v1/departments` | `GET` | Authenticated | `admin.access` | Lists all company departments and designated heads. |
| `/api/v1/designations` | `GET` | Authenticated | `admin.access` | Lists all company designations and rank levels. |
| `/api/v1/dashboard/summary`| `GET` | Authenticated | `admin.access` | Computes today's operational metrics, attendance percentages, and exception counts. |
| `/api/v1/reports` | `GET` | Authenticated | `reports.view` | Generates aggregated report datasets for attendance, leaves, and tasks. |
| `/api/v1/billing` | `GET` | Authenticated | `OWNER` | Fetches subscription details, plan limits, employee usage, and invoice history. |
| `/api/v1/billing/invoices/[id]`| `GET` | Authenticated | `OWNER` | Retrieves detailed GST tax invoice with line item breakdown. |
| `/api/v1/idcard` | `GET` | Authenticated | Personal | Returns verified digital ID card payload including signed QR validation token. |
| `/api/v1/consent` | `POST` | Authenticated | Personal | Records employee consent acceptance or withdrawal with timestamp and IP address. |
| `/api/v1/audit` | `GET` | Authenticated | `audit.view` | Fetches recent immutable audit events with actor, action, and diff details. |
| `/api/v1/cloudinary/sign` | `POST` | Authenticated | Personal | Generates secure cryptographic signature for client-side direct media uploads. |

---

## 8. Feature Flags & Configuration Matrix

Feature flags allow tenant-level customization of module behaviors without code redeployment.

| Module | Feature Flag Key | Feature Name | Default | Built Status | Operational Effect When Enabled |
|---|---|---|---|---|---|
| `ATTENDANCE` | `geofence` | Permitted-Area Check | **Enabled** | **Active** | Enforces branch geofence boundary checks on punch taps. |
| `ATTENDANCE` | `any_branch_check_in` | Any Location Punch | Disabled | **Active** | Allows employees to check in at any company office branch. |
| `ATTENDANCE` | `multiple_punch` | Multiple Punches / Day | Disabled | **Active** | Permits multiple check-in/out cycles within a single working shift. |
| `ATTENDANCE` | `gps_capture` | GPS Capture Toggle | Enabled | *Reserved* | Reserved for future option to disable location checks completely. |
| `ATTENDANCE` | `outside_area_approval`| Outside-Area Approval | Enabled | *Reserved* | Governs whether out-of-bounds punches raise an action tile. |
| `ATTENDANCE` | `offline_capture` | Offline Punch Capture | Enabled | *Reserved* | Client-side queueing is currently active by default in offline client. |
| `ATTENDANCE` | `missed_punch_correction`| Punch Correction | Enabled | *Reserved* | Rebuild planned; regularisation currently handled via Exception Queue. |
| `ATTENDANCE` | `late_penalty` | Late Penalty Deduction | Enabled | *Reserved* | Feeds automated salary deduction rules in payroll engine. |
| `ATTENDANCE` | `late_exemption` | Late Exemption Workflow| Enabled | *Reserved* | Allows managers to waive late marks for specific incidents. |
| `TASKS` | `proof_photo` | Photo Proof of Work | **Enabled** | **Active** | Enables mandatory camera photo upload on task completion. |
| `TASKS` | `proof_file` | File Attachment Proof | **Enabled** | **Active** | Enables document and file upload on task completion. |
| `TASKS` | `multiple_assignees` | Multiple Assignees | Disabled | *Reserved* | Extends task assignment to multi-user collaborative groups. |
| `TASKS` | `recurring_tasks` | Recurring Task Schedules| Disabled| *Reserved* | Automated cron-like task creation on daily/weekly schedules. |
| `TASKS` | `proof_video` | Video Proof | Disabled | *Reserved* | Enables short video proof uploads for field jobs. |
| `TASKS` | `gps_proof` | Task GPS Verification | Disabled | *Reserved* | Verifies employee location at the exact moment of task completion. |
| `PERFORMANCE`| `leaderboard` | Public Leaderboard | Disabled | **Active** | Exposes the company and department gamification ranking table. |
| `PERFORMANCE`| `rewards` | Rewards Store | Disabled | **Active** | Activates the points redemption catalog for company perks. |
| `PAYROLL` | `overtime` | Overtime Pay Calculation| Disabled| *Reserved* | Automated overtime rate calculations based on excess punch hours. |
| `PAYROLL` | `advances` | Salary Advance Recovery| Disabled| *Reserved* | Monthly deduction schedules for disbursed salary advances. |
| `PAYROLL` | `loans` | Staff Loan Management | Disabled | *Reserved* | Multi-month EMI loan deductions within payroll runs. |
| `PAYROLL` | `incentives` | Performance Incentives | Disabled | *Reserved* | Direct disbursement of variable incentive bonuses. |
| `PAYROLL` | `payslip_delivery` | Automated Payslip Email | Enabled | *Reserved* | Auto-dispatching payslip PDF attachments upon payroll run lock. |
| `NOTIFICATIONS`| `push` | Mobile Push Notifications| Enabled| *Reserved* | Native APNs and FCM push notifications delivery. |
| `NOTIFICATIONS`| `email` | Email Notifications | Enabled | *Reserved* | SMTP delivery of transactional notifications beyond auth/billing. |
| `NOTIFICATIONS`| `whatsapp` | WhatsApp Alerts | Disabled | *Reserved* | Automated WhatsApp Business API alerts for shifts and tasks. |
| `NOTIFICATIONS`| `sms` | SMS Alerts | Disabled | *Reserved* | Standard transactional SMS notifications for feature events. |

---

## 9. Security, Data Isolation & Hardening Controls

FlowHRMS enforces a defense-in-depth security architecture certified against common SaaS vulnerability vectors.

### 9.1 Tenant Data Isolation
- **Application-Layer Scoping:** Every database query generated by server actions and API handlers filters strictly by `tenantId` extracted from the cryptographically verified session token.
- **Row Level Security (RLS):** RLS is enabled across all tenant database tables (`scripts/setup-rls.ts`) as a fallback failsafe, denying anonymous and unauthorized access.
- **Cryptographic Storage Separation:** Object storage paths in Supabase Storage enforce tenant folder isolation:
  $$\text{Path: } \texttt{\{bucket\}/\{tenantId\}/\{entityId\}/\{fileName\}}$$
  Storage policies reject cross-tenant directory traversals.

### 9.2 Authorization & Access Guards
- **Anti-Self-Approval Guard (`lib/authz/approvals.ts`):** Enforces separation of duties. Submitting employees are strictly prohibited from approving their own requests.
- **Privilege Rank Anti-Escalation (`lib/roles/policy.ts`):** Prevents privilege escalation. Users can only assign roles with a rank strictly lower than their own.
- **Record Scoping Engine (`lib/authz/scope.ts`):** Restricts departmental and line managers to accessing only records belonging to their explicit direct/indirect reporting tree.

### 9.3 Data Integrity & Audit Ledger
- **Append-Only Audit Ledger:** Mutations to sensitive data (salaries, roles, employee status, module settings) write immutable rows to `audit_events`. Update and delete operations are completely disabled for the audit table.
- **Authoritative Server Time:** Device clocks are never trusted for attendance punch timestamps, payroll cutoff calculations, or audit logs; PostgreSQL `now()` is authoritative.
- **Formula Injection Defense:** All dynamic CSV exports escape spreadsheet formula triggers (`=`, `+`, `-`, `@`) to protect administrator workstations from malicious CSV payload execution.

---

## 10. Implementation Audit & Gap Analysis

To provide transparent visibility for engineering and business leadership, the table below provides an honest accounting of feature completion across all capability domains.

| Functional Domain | Production Complete Features | Partial Implementation | Excluded / Future Roadmap |
|---|---|---|---|
| **Core HR & Master Data** | Employee directory, Profile view/edit, Multi-branch management, Geofences, Departments, Designations, Role templates (8), Digital ID cards with QR/Barcode. | Employee document upload & verification (active, but missing auto-expiry alerts), Employment types (set at invite, not editable). | Biometric hardware integration, Org chart tree visualizer, Custom dynamic fields. |
| **Attendance & Time** | Web/Mobile GPS punch, Branch geofencing, Outside-area exceptions, Manager review queue, Night shifts (up to 18h), Authoritative server time, Holiday calendar, Weekly offs. | Offline punch queue (active in client, service worker cache being optimized), Shift assignments (fixed shift per person, no rotational rosters). | Facial recognition attendance, Continuous background GPS tracking (deliberately excluded for privacy). |
| **Leave Management** | Leave application, Full/Half day types, Emergency leave, Overlap prevention, Conflict warning, Paid/Unpaid decision tiles, LOP payroll integration. | Leave balances (V1 operates on a simplified no-balance approval model; accrual rules planned for V2). | Sandwiched holiday deductions, Leave encashment calculations. |
| **Payroll Inputs** | Salary structure configuration, Earnings/Deductions master, Attendance-linked payable days, LOP deductions, Payroll run locking, Digital payslips. | Payslip export (Web/Mobile itemized view complete; automated PDF email dispatch reserved). | Hardcoded statutory formulas (PF/ESI/TDS formulas excluded by Design Decision D-P3-01). |
| **Tasks & Delegation** | Work assignments, Priority flags, Due dates, Single assignee, Photo/File proof of work, Review tiles, Manager workboard, Performance tie-in. | Task activity comments (proof notes supported, full comment thread in design). | Recurring task scheduler, Multiple collaborative assignees, Video proof uploads. |
| **Performance & Rewards**| Evidence-based points engine, Reliability streaks, Achievement badges, Quests, Company leaderboard, Peer kudos with quotas, Rewards store. | Performance history (points ledger complete; formal performance appraisal cycle in planning). | Subjective manager performance ratings, 360-degree feedback reviews. |
| **Expenses** | Multi-category expense filing, Receipt upload to private storage, Approval tiles, Payroll run settlement route, Direct reference settlement. | Advance requests (schema and flow drafted, full UI integration in Phase E3). | Multi-level hierarchical approval chains (single-level by design in V1). |
| **Field Workforce** | 4-tap trip timeline (Going out, Reached, End, Back), Google Routes driving distance calculation, Auto travel allowance generation. | Field place book (custom place tagging active; automated geofence snapping in tuning). | Continuous breadcrumb tracking (deliberately excluded to guarantee employee privacy). |
| **DPDP Compliance** | Versioned consent notices, Granular consent items, Pre-login consent enforcement, Data Subject Request portal (Export/Correction/Erasure). | Automatic retention purge job (currently triggered via manual maintenance script). | Third-party consent management platform integrations. |
| **Billing & SaaS Ops** | Core/Pro/Business plans, Razorpay payment orders, Webhook processing, GST-compliant invoice generation, Platform operator console. | Proration on mid-cycle upgrades (currently applies next-billing-cycle adjustment). | Multi-currency billing (INR exclusively supported in current release). |
| **Mobile App (Expo)** | Complete dashboard, Punch clock, Task manager, Leave manager, Directory, Profile, Digital ID card, Payslip viewer, Document upload. | Biometric app lock (FaceID/Fingerprint integration drafted in SecureStore). | Native Android widget for quick one-tap home screen punch. |

---

*FlowHRMS Specification Document — End of File.*
