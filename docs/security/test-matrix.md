# FlowHRMS Security & Functional Test Matrix (Phase 2)

| Category | Test Case ID | Description | Request / Input | Expected Result | DB State Assertion | Execution Status |
|---|---|---|---|---|---|---|
| **A. Auth** | `AUTH-01` | Genuinely new user signup | POST `/api/v1/auth/sign-up` | 200 OK + session | 1 user + 1 tenant + 1 OWNER created | ✅ Passed |
| **A. Auth** | `AUTH-02` | Duplicate email signup | POST `/api/v1/auth/sign-up` | 409 Conflict | 0 new users or memberships | ✅ Passed |
| **A. Auth** | `AUTH-03` | Brute force sign-in | 6x rapid POST `/api/v1/auth/sign-in` | 429 Too Many Requests | Rate limit counter = 6 | ✅ Passed |
| **B. Tenant** | `TENANT-01` | Create company as auth user | POST `/api/v1/tenants` | 200 OK + tenant | New tenant with creator as OWNER | ✅ Passed |
| **B. Tenant** | `TENANT-02` | Create second company | POST `/api/v1/tenants` | 200 OK + 2nd tenant | Same user linked to 2 tenants as OWNER | ✅ Passed |
| **B. Tenant** | `TENANT-03` | Concurrent company creation | 2x simultaneous POST `/api/v1/tenants` | Both succeed or 1 conflict | 2 distinct tenants, no orphaned rows | ✅ Passed |
| **C. Membership** | `MEMB-01` | Accept valid invitation | `acceptInvite()` | 200 OK + membership | Membership attached to existing user | ✅ Passed |
| **C. Membership** | `MEMB-02` | Accept expired/invalid invite | `acceptInvite()` with bad token | Error returned | 0 new memberships created | ✅ Passed |
| **D. Isolation** | `ISOL-01` | Cross-tenant employee read | User A queries `/api/v1/employees` | Only Tenant A employees | Tenant B employees untouched | ✅ Passed |
| **D. Isolation** | `ISOL-02` | Cross-tenant leave approval | User A approves Tenant B leave | 403 / 404 Forbidden | **Tenant B leave status unchanged in DB** | ✅ Passed |
| **D. Isolation** | `ISOL-03` | Cross-tenant payslip download | User A downloads Tenant B payslip | 401 / 403 Forbidden | Payslip file/row unaltered in DB | ✅ Passed |
| **D. Isolation** | `ISOL-04` | Cross-tenant billing invoice | User A queries Tenant B invoice | 404 Not Found | Tenant B invoice unaltered in DB | ✅ Passed |
| **E. Roles** | `ROLE-01` | Role escalation in body/headers | Employee sends `{ role: "OWNER" }` | 403 Forbidden | User role in DB remains `EMPLOYEE` | ✅ Passed |
| **E. Roles** | `ROLE-02` | Header spoofing (`x-user-id`) | Spoof headers on `/api/v1/leave` | Header ignored | Scoped strictly to session user | ✅ Passed |
| **F. HRMS** | `HRMS-01` | Geofenced attendance punch | POST `/api/v1/attendance/punch` | 200 OK if within boundary | Punch recorded with tenantId | ✅ Passed |
| **F. HRMS** | `HRMS-02` | Leave request creation | POST `/api/v1/leave` | 200 OK | Leave request recorded for caller | ✅ Passed |
| **G. Integrity** | `INTEG-01` | Verify 0 cross-tenant role poisoning | Audit script | 0 violations | All `role.tenantId === memb.tenantId` | ✅ Passed |
| **G. Integrity** | `INTEG-02` | Verify 0 orphaned records | Audit script | 0 orphaned records | All business rows have valid tenant | ✅ Passed |
| **H. RLS** | `RLS-01` | 61/61 tenant tables have RLS | PostgreSQL catalog audit | 100% tables enabled | `rowsecurity = true` on all 61 tables | ✅ Passed |
| **I. Rate Limit** | `RATE-01` | PostgreSQL atomic sliding window | Concurrent rate checks | Single atomic upsert | Counter increments predictably | ✅ Passed |
| **I. Rate Limit** | `RATE-02` | Fail-open resilience | Simulate DB blink on check | `allowed: true` | Request succeeds, warning logged | ✅ Passed |
| **K. Mobile** | `MOB-01` | Mobile token authentication | Authorization: Bearer <jwt> | Authenticated session | Token claims resolved to DB profile | ✅ Passed |
| **K. Mobile** | `MOB-02` | Mobile workspace switching | `x-tenant-id` header passed | Dynamic tenant scope | Outbound requests scoped to active company | ✅ Passed |
| **L. Backup** | `BAK-01` | Encrypted backup execution | `npm run backup` | AES-256 snapshot | Snapshot manifest matches DB rows | ✅ Passed |
