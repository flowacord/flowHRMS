# FlowHRMS Security & End-to-End Test Strategy

**Environment Policy:** Shared Database with Production Data Protection  
**Safety Mandate:** Zero modification or mutation of real client records (`GROUP G`, `Everest Ply`, `Demo Trading Co.`, etc.).  
**Framework:** Vitest (Integration & Unit) + Playwright/E2E API Harness  

---

## 1. Principles of Verification

### A. Execution Over Planning
Test strategies are useless without executable automated implementations. Every test scenario described in this strategy must have a corresponding `.test.ts` file that executes in Vitest.

### B. Database-State Assertions for Negative Tests
HTTP 401/403/404 responses are necessary but **insufficient** on their own. A flawed endpoint could execute an unauthorized SQL `UPDATE` or `DELETE` and subsequently throw an unhandled error or return 403.
- **Rule:** Before any negative test (cross-tenant mutation, ID spoofing, privilege escalation), take a snapshot of the targeted record in PostgreSQL.
- After the request returns 403/404, query PostgreSQL directly and assert that:
  1. The record still exists.
  2. Its version, timestamp, and fields are **byte-for-byte identical**.
  3. No new rows were inserted in related tables.

### C. Synthetic Tenant Isolation
Because development and production data share a single Supabase PostgreSQL instance:
1. All test tenants use unique UUIDs and prefixed names: `Synthetic Test Corp <timestamp>`.
2. All test user emails use isolated domains: `<uuid>@flowhrms-test.internal`.
3. Test suites must never query or mutate tenants where `name IN ('GROUP G', 'Everest Ply', 'Demo Trading Co.', 'Sunrise Traders')`.
4. In `afterAll()`, suites purge strictly their own synthetic fixtures by tenant ID.

---

## 2. Test Architecture & Structure

```text
apps/web/src/tests/
├── auth-tenant-isolation.test.ts   # 12 Scenarios: Cross-tenant isolation & privilege escalation
├── workspace-switching.test.ts     # 4 Scenarios: Multi-workspace listing, creation, and headers
├── rate-limiter.test.ts            # 3 Scenarios: Distributed sliding window & 429 throttling
└── security-phase2.test.ts         # Phase 2 Suite: DB state assertions & regression invariants
```

---

## 3. Scope of Automation

1. **Authentication & Identity Lifecycle:**
   - Registration, login, duplicate email rejection (409 Conflict), session resolution, and cookie handling.
2. **Company Provisioning:**
   - Atomic interactive transactions creating tenant, standard system roles, permissions, and `OWNER` membership.
3. **Workspace Switching:**
   - Multi-membership listing, switching via `flowhrms_active_tenant` cookie and `x-tenant-id` header.
4. **Negative Mutation DB Verification:**
   - Direct verification that cross-tenant `PUT`, `POST`, `PATCH`, and `DELETE` calls leave target records 100% unaltered.
5. **Rate Limiting Resilience:**
   - Sliding-window counter, fail-open behavior, IP isolation, and header correctness.
