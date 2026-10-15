# FlowHRMS Security Audit: Known Risks & Operational Defenses

**Document Version:** 1.0  
**Audit Scope:** Multi-Tenant SaaS Platform Security & Production Integrity  

---

## 1. Deferred Tasks (Approved Scope Boundaries)

As explicitly directed for this phase, the following infrastructure operations are deferred:
1. **Physical Database Separation (Dev vs. Prod):**
   - *Current State:* Demo companies (`FlowHRMS Demo`, `Demo Trading Co.`) coexist in the same PostgreSQL database as real production clients (`GROUP G`, `Everest Ply`).
   - *Risk:* A rogue direct SQL query or erroneous migration script executed against `DATABASE_URL` could impact all tenants.
   - *Compensating Controls:*
     - Zero-trust application-layer query scoping (`where: { tenantId }`).
     - PostgreSQL RLS enabled on all 61 tenant tables.
     - Strict testing protocol prohibiting all tests from touching non-synthetic tenants.
     - Pre-migration encrypted snapshots (`npm run backup`).
2. **Production Secret & Key Rotation:**
   - *Current State:* Existing Supabase keys and database passwords remain active.
   - *Risk:* Historical keys may exist in developer environments.
   - *Compensating Controls:* Service-role key removed from all client-side code and mobile apps. All client calls use public anon keys or verified JWT bearer tokens.

---

## 2. Active Mitigations & Security Controls

| Vulnerability Area | Previous State | Current Hardened State |
|---|---|---|
| **Identity Impersonation** | Read `x-user-id` and `x-user-email` directly from request headers | Headers completely stripped/ignored. Identity derived 100% from verified Supabase session claims. |
| **Account Hijacking** | Re-used existing Supabase identity during public signup without password | Rejects duplicate emails with HTTP 409 Conflict; requires normal sign-in. |
| **Unauthenticated Payslip Download** | `GET /api/v1/payslips/download?id=uuid` returned salary sheet without session | Strictly requires authenticated session. Asserts caller is the employee or payroll manager. |
| **Credential Stuffing** | No rate limits on auth endpoints | Distributed atomic sliding-window rate limiter (5 req/min on sign-in, 3 req/min on sign-up). |
| **Single-Tenant Web Session** | Query ordered `createdAt: asc` and took first membership | Multi-tenant session resolution via `flowhrms_active_tenant` cookie with fallback. |
| **Onboarding Lockout** | Users with 0 memberships redirected to dead-end `/unauthorized` | Redirects to dedicated `/onboarding` screen to create or join a company. |
| **Backdoor Demo Credentials** | Hardcoded tokens (`demo-token-admin`) and passwords (`FlowHRMS2026!`) | Completely purged from web and mobile codebases. |

---

## 3. Operational Guardrails

1. **Synthetic Data Policy:** All automated tests must use synthetic fixtures (`Synthetic Test Corp *`, `*@flowhrms-test.internal`) and clean up only their own test IDs.
2. **Production Backup Rehearsal:** Before applying future schema modifications, run `npm run backup` followed by `npm run backup-rehearse` to ensure backup integrity.
3. **Fail-Open Policy for Auxiliary Rate Limiter:** The rate limiter fails open (`allowed: true`) on database network blinks to ensure legitimate users are never locked out of HRMS functions.
