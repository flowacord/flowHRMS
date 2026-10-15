# FlowHRMS Complete API Route & Authorization Inventory

**Scope:** All HTTP endpoints under `apps/web/src/app/api/`  
**Security Model:** Zero-trust caller headers, server-verified Supabase session, tenant-scoped membership resolution.

---

## Route Classification Table

| Route Path & Method | Module | Auth Requirement | Required Role / Perms | Tenant Context Source | Tenant Membership Validation | Tables Accessed | In-Tenant Scoping | Rate Limit | Status |
|---|---|---|---|---|---|---|---|---|---|
| `GET /api/health` | System | Public | None | None | None | N/A (Ping) | N/A | Default | ✅ Verified |
| `POST /api/razorpay/webhook` | Billing | Webhook Signature | HMAC SHA-256 signature | Payload | Subscription lookup | `tenants`, `subscriptions`, `invoices` | Scoped by subscription | Default | ✅ Verified |
| `POST /api/v1/auth/sign-in` | Auth | Public | None | N/A | N/A | `rate_limit_entries`, `users`, `tenant_memberships` | N/A | 5 req / 60s / IP | ✅ Verified (Distributed) |
| `POST /api/v1/auth/sign-up` | Auth | Public | None | N/A | N/A | `rate_limit_entries`, `users`, `tenants`, `tenant_memberships` | N/A | 3 req / 60s / IP | ✅ Verified (Distributed) |
| `GET /api/v1/tenants` | Workspace | Authenticated | Any active user | Caller session | Lists all active memberships for user | `tenants`, `tenant_memberships`, `roles` | Strict caller membership | Default | ✅ Verified |
| `POST /api/v1/tenants` | Workspace | Authenticated | Authenticated user | Session identity | New tenant creation + OWNER assignment | `tenants`, `roles`, `permissions`, `tenant_memberships`, `audit_logs` | Creates isolated tenant | Default | ✅ Verified |
| `GET /api/v1/account` | Account | Authenticated | Authenticated user | Session identity | Verifies caller user profile | `users`, `tenant_memberships` | User profile | Default | ✅ Verified |
| `PUT /api/v1/account` | Account | Authenticated | Authenticated user | Session identity | Verifies caller user profile | `users` | User profile | Default | ✅ Verified |
| `GET /api/v1/access-levels` | Authz | Authenticated | `roles.manage` or Owner | Header/Cookie | Active tenant membership | `roles`, `permissions`, `role_permissions` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/dashboard/summary` | Dashboard | Authenticated | Member of tenant | Header/Cookie | Verified active membership | `attendance_records`, `employees`, `leave_requests` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/employees` | Employees | Authenticated | `employees.view` | Header/Cookie | Active tenant membership | `tenant_memberships`, `users`, `departments`, `designations` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/employees` | Employees | Authenticated | `employees.manage` | Header/Cookie | Active tenant membership | `tenant_memberships`, `users` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/attendance/today` | Attendance | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `attendance_records`, `attendance_punches` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/attendance/punch` | Attendance | Authenticated | `attendance.punch` | Header/Cookie | Active tenant membership | `attendance_records`, `attendance_punches`, `branches` | `where: { tenantId }` + geofence | Default | ✅ Verified |
| `GET /api/v1/attendance/branch` | Attendance | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `branches` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/attendance/rules` | Attendance | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `attendance_rules` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/leave` | Leave | Authenticated | `leave.view` or Self | Header/Cookie | Active tenant membership | `leave_requests`, `leave_balances` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/leave` | Leave | Authenticated | `leave.request` | Header/Cookie | Active tenant membership | `leave_requests` | `where: { tenantId, membershipId }` | Default | ✅ Verified |
| `PATCH /api/v1/leave` | Leave | Authenticated | `leave.approve` | Header/Cookie | Active tenant membership | `leave_requests` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/payroll` | Payroll | Authenticated | `payroll.view` or Owner | Header/Cookie | Active tenant membership | `payroll_runs`, `payroll_lines` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/payroll` | Payroll | Authenticated | `payroll.manage` | Header/Cookie | Active tenant membership | `payroll_runs`, `payroll_lines` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/payroll/export` | Payroll | Authenticated | `payroll.manage` | Header/Cookie | Active tenant membership | `payroll_runs`, `payroll_lines` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/payslips` | Payslips | Authenticated | `payroll.view` or Self | Header/Cookie | Active tenant membership | `payroll_lines` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/payslips/download` | Payslips | Authenticated | Self or `payroll.manage` | Header/Cookie | Active tenant membership | `payroll_lines`, `payroll_runs` | `where: { tenantId, id }` | Default | ✅ Verified |
| `GET /api/v1/billing` | Billing | Authenticated | `company.settings.manage` | Header/Cookie | Active tenant membership | `subscriptions`, `invoices`, `payment_methods` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/billing` | Billing | Authenticated | `company.settings.manage` | Header/Cookie | Active tenant membership | `subscriptions`, `invoices` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/billing/invoices/[invoiceId]` | Billing | Authenticated | `company.settings.manage` | Header/Cookie | Active tenant membership | `invoices` | `where: { tenantId, id: invoiceId }` | Default | ✅ Verified |
| `GET /api/v1/audit` | Audit | Authenticated | `audit.view` (Owner/Admin) | Header/Cookie | Active tenant membership | `audit_logs` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/consent` | Consent | Authenticated | Authenticated user | Header/Cookie | Active tenant membership | `consent_records` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/consent` | Consent | Authenticated | Authenticated user | Header/Cookie | Active tenant membership | `consent_records` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/idcard` | ID Card | Authenticated | `employees.manage` | Header/Cookie | Active tenant membership | `id_card_templates` | `where: { tenantId }` | Default | ✅ Verified |
| `PUT /api/v1/idcard` | ID Card | Authenticated | `employees.manage` | Header/Cookie | Active tenant membership | `id_card_templates` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/departments` | Org | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `departments` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/designations` | Org | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `designations` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/documents` | Documents | Authenticated | Self or `employees.manage` | Header/Cookie | Active tenant membership | `employee_documents` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/modules` | Modules | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `tenant_modules` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/reports` | Reports | Authenticated | `reports.view` | Header/Cookie | Active tenant membership | `attendance_records`, `leave_requests`, `payroll_runs` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/settings` | Settings | Authenticated | `company.settings.manage` | Header/Cookie | Active tenant membership | `tenant_settings` | `where: { tenantId }` | Default | ✅ Verified |
| `GET /api/v1/tasks` | Tasks | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | `tasks` | `where: { tenantId }` | Default | ✅ Verified |
| `POST /api/v1/cloudinary/sign`| Storage | Authenticated | Member of tenant | Header/Cookie | Active tenant membership | None (Signs HMAC) | Path includes `tenantId` | Default | ✅ Verified |
