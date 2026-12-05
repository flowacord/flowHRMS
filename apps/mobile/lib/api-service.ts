import { apiClient } from './api';
import { parseAppNotices, type AppNotice, type ShownNotices } from './consent-notice';

export interface ApiResponse<T = unknown> {
  ok: boolean;
  data?: T;
  message?: string;
  error?: string | null;
}

/**
 * Mobile API Service Layer
 * Connects all mobile screens to the FlowHRMS Next.js Backend (/api/v1/...)
 * with resilient offline fallback defaults and typed data structures.
 */

// 1. Authentication Service
export const authService = {
  /** `identifier`: an email or an Indian mobile number, as typed. */
  async signIn(identifier: string, password: string) {
    const res = await apiClient<any>('/auth/sign-in', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    });
    if (res.data?.ok) {
      return { ok: true, data: res.data, message: 'Signed in successfully.' };
    }
    return { ok: false, error: res.error || res.data?.error || 'Invalid credentials', fieldErrors: res.fieldErrors };
  },

  async signUp(payload: {
    companyName: string;
    fullName: string;
    email: string;
    mobileNumber: string;
    password: string;
    teamSize: string;
    industry: string;
    dpdpConsent: boolean;
    /** The boxes ticked on each notice shown (GET /auth/sign-up/notices). */
    consents?: Record<string, string[]>;
    /** Which version of each notice was shown: consent is recorded only against it. */
    shown?: ShownNotices;
  }) {
    const res = await apiClient<any>('/auth/sign-up', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, data: res.data, message: res.data.message || 'Workspace created successfully.' };
    }
    return {
      ok: false,
      error: res.error || res.data?.error || 'Sign up failed',
      code: res.code ?? res.data?.code,
      fieldErrors: res.fieldErrors,
    };
  },
};

/**
 * Forgot password (POST /api/v1/auth/forgot-password, no session). What comes
 * next depends only on what was typed, never on whether an account exists:
 * 'email' (ask Supabase for the reset email from the phone), 'code' (an SMS
 * code may be on its way) or 'ask-admin' (SMS reset is off).
 */
export type ForgotPasswordNext = 'email' | 'code' | 'ask-admin';

export const passwordResetService = {
  async forgotPassword(
    identifier: string,
  ): Promise<{ ok: true; next: ForgotPasswordNext } | { ok: false; error: string; fieldErrors?: Record<string, string> }> {
    const res = await apiClient<{ ok: boolean; next?: ForgotPasswordNext }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
    const next = res.data?.next;
    if (res.data?.ok && (next === 'email' || next === 'code' || next === 'ask-admin')) return { ok: true, next };
    return { ok: false, error: res.error || 'Something went wrong. Try again.', fieldErrors: res.fieldErrors };
  },

  /** The 6-digit SMS code and a new password (POST /api/v1/auth/reset-with-code). */
  async resetWithCode(body: {
    identifier: string;
    code: string;
    password: string;
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean }>('/auth/reset-with-code', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.data?.ok) return { ok: true };
    return { ok: false, error: res.error || 'Wrong or expired code.' };
  },
};

/** The notices a new company owner accepts, in full: shown before the account is created. */
export async function fetchSignUpNotices(): Promise<{ ok: true; notices: AppNotice[] } | { ok: false; error: string }> {
  const res = await apiClient<any>('/auth/sign-up/notices', { method: 'GET' });
  // Shown only if every notice is complete: version, text hash, sections, boxes.
  const notices = res.data?.ok ? parseAppNotices(res.data.notices) : null;
  if (notices) return { ok: true, notices };
  return { ok: false, error: res.error || 'Could not load the notices. Check your connection and try again.' };
}

/**
 * Overtime and working hours (spec 2026-12-05-overtime §6.1): WorkPolicy in
 * apps/web/src/lib/overtime/policy.ts, as /attendance/rules reads and saves it.
 */
export interface WorkPolicyFields {
  /** Minutes from midnight; null = no last check-out time. */
  lastCheckOutMinutes: number | null;
  dayCountedBy: 'SHIFT' | 'HOURS';
  overtimeEnabled: boolean;
  /** 0–240. */
  overtimeMinimumMinutes: number;
  /** 5–120. */
  overtimeReminderMinutes: number;
  /** Rupees an hour, 0–100000. */
  overtimeRatePerHour: number;
  /** 0–480; 0 is off. */
  outsideAlertMinutes: number;
}

/** GET /api/v1/attendance/rules `data`. */
export interface AttendanceRules extends WorkPolicyFields {
  version: number;
  shift: {
    id: string;
    name: string;
    startMinutes: number;
    endMinutes: number;
    startFormatted: string;
    endFormatted: string;
    graceMinutes: number;
  };
  weeklyOff: string[];
  weeklyOffDays: number[];
  gracePeriodMinutes: number;
  latePenaltyDays: number;
  geofenceRadiusMeters: number;
  requireReasonOutsideArea: boolean;
  autoCheckOut: boolean;
  autoCheckOutAfterMinutes: number;
  /** The Permitted-area check (geofence feature) is on: overtime needs it. */
  geofenceOn?: boolean;
  branches: Array<{
    id: string;
    name: string;
    address: string;
    radiusM: number;
    lat?: number | null;
    lng?: number | null;
  }>;
}

/** PUT /api/v1/attendance/rules: anything left out is kept as stored. */
export interface AttendanceRulesPayload extends Partial<WorkPolicyFields> {
  shiftStart: string;
  shiftEnd: string;
  gracePeriodMinutes?: number;
  weeklyOff?: string[];
  latePenaltyDays?: number;
  geofenceRadiusMeters?: number;
  autoCheckOut?: boolean;
  autoCheckOutAfterMinutes?: number;
}

// 2. Attendance Service
export const attendanceService = {
  async getToday() {
    const res = await apiClient<any>('/attendance/today', { method: 'GET' });
    return res.data?.data ?? null;
  },

  async punch(
    action: string,
    coords?: {
      latitude?: number;
      longitude?: number;
      accuracy?: number;
      address?: string;
      timestamp?: number;
      isMocked?: boolean;
    },
    targetMembershipId?: string,
    clientRequestId?: string
  ) {
    const res = await apiClient<any>('/attendance/punch', {
      method: 'POST',
      body: JSON.stringify({
        action,
        latitude: coords?.latitude,
        longitude: coords?.longitude,
        accuracy: coords?.accuracy,
        address: coords?.address,
        timestamp: coords?.timestamp,
        isMocked: coords?.isMocked,
        clientRequestId: clientRequestId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : undefined),
        targetMembershipId,
      }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.punch };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Punch failed' };
  },

  async getRules(): Promise<AttendanceRules | null> {
    const res = await apiClient<{ ok: boolean; data?: AttendanceRules }>('/attendance/rules', { method: 'GET' });
    return res.data?.data ?? null;
  },

  /** Refusals (auto check-out, overtime, limits) come back in `error`, worded by the server. */
  async updateRules(payload: AttendanceRulesPayload) {
    const res = await apiClient<any>('/attendance/rules', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message || 'Rules updated.' };
    }
    return { ok: false, success: false, error: res.error || 'Failed to update rules' };
  },

  async updateBranchLocation(payload: {
    branchId: string;
    name?: string;
    address?: string;
    lat?: number | null;
    lng?: number | null;
    radiusM?: number;
  }) {
    const res = await apiClient<any>('/attendance/branch', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message || 'Office location updated.', branch: res.data.branch };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to update office location', fieldErrors: res.fieldErrors };
  },
};

// 2b. Overtime Service (spec 2026-12-05-overtime §6.12)

export type OvertimeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** One overtime request: OvertimeView in apps/web/src/lib/overtime/service.ts. */
export interface OvertimeRow {
  id: string;
  membershipId: string;
  name: string;
  /** YYYY-MM-DD. */
  workDate: string;
  status: OvertimeStatus;
  running: boolean;
  fromAt: string;
  punchInAt: string;
  toAt: string | null;
  insideMinutes: number | null;
  outsideMinutes: number | null;
  unknownMinutes: number | null;
  approvedMinutes: number | null;
  /** Null unless it is your own or you run the whole company. */
  ratePerHour: number | null;
  amount: number | null;
  decidedByName: string | null;
  decisionReason: string | null;
  canDecide: boolean;
  /** Still waiting on a decision or on its minutes, from any month; absent from older servers. */
  needsAction?: boolean;
}

/** One person's month (company-wide roles only). */
export interface OvertimeSummaryRow {
  membershipId: string;
  name: string;
  employeeCode: string | null;
  approvedMinutes: number;
  ratePerHour: number;
  amount: number;
  pending: number;
}

export interface OvertimeRatePerson {
  membershipId: string;
  name: string;
  employeeCode: string | null;
  /** Rupees an hour; null = the company rate. */
  ratePerHour: number | null;
}

export type OvertimeResult<T> =
  | { ok: true; data: T; companyWide: boolean }
  | { ok: false; error: string; status?: number; code?: string };

export const overtimeService = {
  /** Your own overtime ("mine") or what you may decide ("team") in a month (YYYY-MM). */
  async list(view: 'mine' | 'team', month: string): Promise<OvertimeResult<OvertimeRow[]>> {
    const res = await apiClient<{ ok: boolean; data?: OvertimeRow[]; companyWide?: boolean }>('/overtime', {
      method: 'GET',
      params: { view, month },
    });
    if (res.data?.ok && Array.isArray(res.data.data)) {
      return { ok: true, data: res.data.data, companyWide: Boolean(res.data.companyWide) };
    }
    return { ok: false, error: res.error || 'Overtime could not be loaded. Try again.', status: res.status, code: res.code };
  },

  /** The month per person, with the total; empty unless you run the whole company. */
  async summary(month: string): Promise<OvertimeResult<{ rows: OvertimeSummaryRow[]; totalAmount: number }>> {
    const res = await apiClient<{
      ok: boolean;
      data?: { rows: OvertimeSummaryRow[]; totalAmount: number };
      companyWide?: boolean;
    }>('/overtime', { method: 'GET', params: { view: 'summary', month } });
    if (res.data?.ok && res.data.data && Array.isArray(res.data.data.rows)) {
      return { ok: true, data: res.data.data, companyWide: Boolean(res.data.companyWide) };
    }
    return { ok: false, error: res.error || 'Overtime could not be loaded. Try again.', status: res.status, code: res.code };
  },

  /** Approve (minutes only for finished overtime) or reject (needs a reason). The server's words come back either way. */
  async decide(body: {
    requestId: string;
    decision: 'APPROVED' | 'REJECTED';
    minutes?: number;
    reason?: string;
  }): Promise<{ ok: true; message: string } | { ok: false; error: string; status?: number }> {
    const res = await apiClient<{ ok: boolean; message?: string }>('/overtime', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (res.data?.ok) return { ok: true, message: res.data.message || 'Saved.' };
    return { ok: false, error: res.error || 'The decision could not be saved. Try again.', status: res.status };
  },

  /** The company rate and everyone's own rate (needs the right to edit attendance rules). */
  async rates(): Promise<
    { ok: true; companyRate: number; people: OvertimeRatePerson[] } | { ok: false; error: string; status?: number }
  > {
    const res = await apiClient<{ ok: boolean; data?: { companyRate: number; people: OvertimeRatePerson[] } }>(
      '/overtime/rates',
      { method: 'GET' }
    );
    if (res.data?.ok && res.data.data && Array.isArray(res.data.data.people)) {
      return { ok: true, companyRate: Number(res.data.data.companyRate) || 0, people: res.data.data.people };
    }
    return { ok: false, error: res.error || 'The rates could not be loaded. Try again.', status: res.status };
  },

  /** Saves changed rows only; null puts a person back on the company rate. */
  async saveRates(
    rates: Array<{ membershipId: string; ratePerHour: number | null }>
  ): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; message?: string }>('/overtime/rates', {
      method: 'PUT',
      body: JSON.stringify({ rates }),
    });
    if (res.data?.ok) return { ok: true, message: res.data.message || 'Saved.' };
    return { ok: false, error: res.error || 'The rates could not be saved. Try again.' };
  },
};

// 3. Dashboard Service
export const dashboardService = {
  async getSummary() {
    const res = await apiClient<any>('/dashboard/summary', { method: 'GET' });
    return res.data?.data ?? null;
  },
};

// 4. Leave Service
export const leaveService = {
  async getBalances() {
    const res = await apiClient<any>('/leave', { method: 'GET' });
    return {
      ok: res.data?.ok ?? true,
      success: res.data?.ok ?? true,
      data: res.data?.data ?? null,
    };
  },

  async getBalancesAndRequests() {
    return this.getBalances();
  },

  async applyLeave(payload: any) {
    const res = await apiClient<any>('/leave', {
      method: 'POST',
      body: JSON.stringify({
        leaveType: payload.leaveType || payload.type,
        leaveCategory: payload.leaveCategory || payload.category,
        startDate: payload.startDate,
        endDate: payload.endDate,
        reason: payload.reason,
        days: payload.days,
        isHalfDay: payload.isHalfDay || payload.type === 'Half Day',
      }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.request ?? res.data };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to apply leave', fieldErrors: res.fieldErrors };
  },

  async decideLeave(payload: {
    requestId: string;
    decision: 'APPROVED' | 'REJECTED';
    paid?: boolean;
    reason?: string;
  }) {
    const res = await apiClient<any>('/leave', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.request };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to update leave request', fieldErrors: res.fieldErrors };
  },
};

// 5. Tasks Service
export const tasksService = {
  async getTasks() {
    const res = await apiClient<any>('/tasks', { method: 'GET' });
    return {
      ok: res.data?.ok ?? true,
      success: res.data?.ok ?? true,
      data: { tasks: res.data?.data ?? [] },
    };
  },

  async createTask(payload: {
    title: string;
    description?: string;
    assignedTo?: string;
    priority?: string;
    dueDate?: string;
    location?: string;
    dueTime?: string;
    category?: string;
    proofRequirement?: string;
  }) {
    const res = await apiClient<any>('/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: { task: res.data.task ?? res.data } };
    }
    return { ok: false, success: false, error: res.error || 'Failed to create task', fieldErrors: res.fieldErrors };
  },

  async updateTaskStatus(id: string, status: string, note?: string, photoUrl?: string) {
    const res = await apiClient<any>('/tasks', {
      method: 'PATCH',
      body: JSON.stringify({ id, status, note, photoUrl }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, updated: res.data.updated };
    }
    return { ok: false, success: false, error: res.error || 'Failed to update task', fieldErrors: res.fieldErrors };
  },
};

// 6. Employees Service
export const employeesService = {
  /** `query` is searched on the server (name, number, email, code): the phone only has masked numbers. */
  async getEmployees(includeLeft?: boolean, query?: string) {
    const q = query?.trim();
    const res = await apiClient<any>('/employees', {
      method: 'GET',
      params: {
        includeLeft: includeLeft ? 'true' : undefined,
        q: q && q.length >= 2 ? q : undefined,
      },
    });
    return {
      ok: res.data?.ok ?? true,
      success: res.data?.ok ?? true,
      data: { employees: res.data?.data ?? [] },
    };
  },

  /**
   * `mobile`: the E.164 number from the mobile box (required by the server).
   * Without an `email` the server invites them on WhatsApp: `whatsappUrl` is
   * the address to open (only for someone who may see the number), and
   * `inviteLink` the link itself, to pass on when there is no address.
   */
  async inviteEmployee(payload: {
    name: string;
    email?: string;
    mobile: string;
    department?: string;
    designation?: string;
    role?: string;
  }) {
    const res = await apiClient<any>('/employees', {
      method: 'POST',
      body: JSON.stringify({
        name: payload.name,
        email: payload.email,
        mobile: payload.mobile,
        department: payload.department,
        designation: payload.designation,
        role: payload.role,
      }),
    });
    if (res.data?.ok) {
      return {
        ok: true,
        success: true,
        message: res.data.message,
        whatsappUrl: typeof res.data.whatsappUrl === 'string' ? (res.data.whatsappUrl as string) : undefined,
        inviteLink: typeof res.data.inviteLink === 'string' ? (res.data.inviteLink as string) : undefined,
        data: { employee: res.data.employee ?? res.data },
      };
    }
    return {
      ok: false,
      success: false,
      error: res.error || 'Failed to invite employee',
      fieldErrors: res.fieldErrors,
      whatsappUrl: undefined,
      inviteLink: undefined,
    };
  },

  /**
   * "Send invitation on WhatsApp" for someone still invited who has no email:
   * a fresh link (the old one stops working) and the WhatsApp address to open.
   * Only for people the server allows (the card shows the button from its
   * canInviteOnWhatsApp).
   */
  async inviteOnWhatsApp(
    membershipId: string,
  ): Promise<{ ok: true; whatsappUrl: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; whatsappUrl?: string }>(
      `/employees/${encodeURIComponent(membershipId)}/invite-whatsapp`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    if (res.data?.ok && res.data.whatsappUrl) return { ok: true, whatsappUrl: res.data.whatsappUrl };
    return { ok: false, error: res.error || "Couldn't make the invitation. Try again." };
  },

  /**
   * "Reset password" for someone else: a one-time link for them, opened in
   * WhatsApp (and emailed when they have a real email). Only for people the
   * server allows (the card shows the button from its canResetPassword).
   */
  async resetPassword(
    membershipId: string,
  ): Promise<{ ok: true; whatsappUrl: string; emailed: boolean } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; whatsappUrl?: string; emailed?: boolean }>(
      `/employees/${encodeURIComponent(membershipId)}/reset-password`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    if (res.data?.ok && res.data.whatsappUrl) {
      return { ok: true, whatsappUrl: res.data.whatsappUrl, emailed: Boolean(res.data.emailed) };
    }
    return { ok: false, error: res.error || "Couldn't make the reset link. Try again." };
  },
};

// 6b. Mobile numbers: Show, and number-change requests (spec 2026-12-05-mobile-number)

export type RevealScreen = 'employee' | 'account';

/** One request on the "Number changes" screen; numbers already masked by the server. */
export interface MobileChangeItem {
  requestId: string;
  displayName: string;
  oldPhone: string;
  newPhone: string;
  reason: string;
  requestedByName: string;
  createdAt: string;
}

export const mobileService = {
  /**
   * Show: the one call that returns a full number. The server decides who
   * may see it and records each press; nothing here keeps or logs it.
   */
  async reveal(userId: string, screen: RevealScreen): Promise<{ ok: true; phone: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; phone?: string }>(
      `/users/${encodeURIComponent(userId)}/mobile/reveal`,
      { method: 'POST', body: JSON.stringify({ screen }) },
    );
    if (res.data?.ok && typeof res.data.phone === 'string') return { ok: true, phone: res.data.phone };
    return { ok: false, error: res.error || "Couldn't show the number." };
  },

  /** Requests this person may decide now; refused (403) for anyone without the approval permission. */
  async listChanges(): Promise<{ ok: true; items: MobileChangeItem[] } | { ok: false; error: string; status?: number }> {
    const res = await apiClient<{ ok: boolean; data?: MobileChangeItem[] }>('/mobile-changes', { method: 'GET' });
    if (res.data?.ok && Array.isArray(res.data.data)) return { ok: true, items: res.data.data };
    return { ok: false, error: res.error || "Couldn't load the number changes. Try again.", status: res.status };
  },

  /** "Request number change", for yourself or someone you are above. */
  async raiseChange(body: {
    targetUserId: string;
    newPhone: string;
    reason: string;
  }): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; message?: string }>('/mobile-changes', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.data?.ok) return { ok: true, message: res.data.message || 'Number change requested.' };
    return { ok: false, error: res.error || "Couldn't send the request. Try again." };
  },

  async decideChange(
    requestId: string,
    body: { decision: 'APPROVED' | 'REJECTED'; note?: string },
  ): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; message?: string }>(
      `/mobile-changes/${encodeURIComponent(requestId)}/decide`,
      { method: 'POST', body: JSON.stringify(body) },
    );
    if (res.data?.ok) return { ok: true, message: res.data.message || 'Saved.' };
    return { ok: false, error: res.error || "Couldn't save the decision. Try again." };
  },
};

// 7. Payroll & Payslips Service
export const payrollService = {
  async getCurrent() {
    const res = await apiClient<any>('/payroll', { method: 'GET' });
    return res.data?.data ?? null;
  },

  async calculate() {
    const res = await apiClient<any>('/payroll', {
      method: 'POST',
      body: JSON.stringify({ action: 'calculate' }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.calculation };
    }
    return { ok: false, success: false, error: res.error || 'Calculation failed' };
  },

  async exportSummary(month?: string) {
    const res = await apiClient<any>('/payroll', {
      method: 'POST',
      body: JSON.stringify({ action: 'export', month }),
    });
    if (res.data?.ok) {
      return {
        ok: true,
        success: true,
        message: res.data.message,
        fileUrl: res.data.fileUrl,
        filename: res.data.filename,
        csvContent: res.data.csvContent,
      };
    }
    return { ok: false, success: false, error: res.error || 'Export failed' };
  },

  async getPayslips(financialYear?: string) {
    const res = await apiClient<any>('/payslips', {
      method: 'GET',
      params: { fy: financialYear || 'FY 2026-27' },
    });
    return {
      ok: res.data?.ok ?? true,
      success: res.data?.ok ?? true,
      data: { payslips: res.data?.data ?? [] },
    };
  },
};

// 8. Reports & Daily Pulse Service
export const reportsService = {
  async getDailyPulse(date?: string) {
    const res = await apiClient<any>('/reports', {
      method: 'GET',
      params: { type: 'daily', ...(date ? { date } : {}) },
    });
    return res.data?.data ?? null;
  },

  async shareDailyPulse() {
    const res = await apiClient<any>('/reports', {
      method: 'POST',
      body: JSON.stringify({ action: 'share-daily' }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || 'Share failed' };
  },

  async getExports() {
    const res = await apiClient<any>('/reports', { method: 'GET' });
    return res.data?.data?.recentExports ?? [];
  },

  async generateExport(reportType: string, dateRange?: string) {
    const res = await apiClient<any>('/reports', {
      method: 'POST',
      body: JSON.stringify({ reportType, dateRange }),
    });
    if (res.data?.ok) {
      return {
        ok: true,
        success: true,
        message: res.data.message,
        filename: res.data.filename,
        csvContent: res.data.csvContent,
        recordsCount: res.data.recordsCount,
        exportItem: res.data.exportItem,
      };
    }
    return { ok: false, success: false, error: res.error || 'Export generation failed' };
  },
};

// 9. Organization: Departments & Designations
export const orgService = {
  async getDepartments() {
    const res = await apiClient<any>('/departments', { method: 'GET' });
    return {
      ok: res.data?.ok ?? true,
      departments: res.data?.data ?? [],
      candidates: res.data?.candidates ?? [],
      data: res.data?.data ?? [],
    };
  },

  async createDepartment(payload: { name: string; lead?: string; headId?: string; code?: string; description?: string }) {
    const res = await apiClient<any>('/departments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, department: res.data.department };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to create department', fieldErrors: res.fieldErrors };
  },

  async deleteDepartment(id: string) {
    const res = await apiClient<any>(`/departments?id=${id}`, {
      method: 'DELETE',
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to delete department' };
  },

  async getDesignations() {
    const res = await apiClient<any>('/designations', { method: 'GET' });
    return {
      ok: res.data?.ok ?? true,
      designations: res.data?.designations ?? res.data?.data ?? [],
      roles: res.data?.roles ?? [],
      data: res.data?.data ?? [],
    };
  },

  async createDesignation(payload: { title?: string; name?: string; department?: string; accessLevel?: string; roleId?: string }) {
    const res = await apiClient<any>('/designations', {
      method: 'POST',
      body: JSON.stringify({
        name: payload.name || payload.title,
        title: payload.title || payload.name,
        roleId: payload.roleId,
        accessLevel: payload.accessLevel,
      }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, designation: res.data.designation };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to create designation', fieldErrors: res.fieldErrors };
  },

  async saveDesignation(payload: { id?: string; name: string; roleId?: string; accessLevel?: string }) {
    const res = await apiClient<any>('/designations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, designation: res.data.designation };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to save designation', fieldErrors: res.fieldErrors };
  },

  async toggleDesignationActive(id: string, active: boolean) {
    const res = await apiClient<any>('/designations', {
      method: 'PATCH',
      body: JSON.stringify({ id, active }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, designation: res.data.designation };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to update designation' };
  },

  async deleteDesignation(id: string) {
    const res = await apiClient<any>(`/designations?id=${id}`, {
      method: 'DELETE',
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to delete designation' };
  },

  async getAccessLevels() {
    const res = await apiClient<any>('/access-levels', { method: 'GET' });
    return {
      ok: res.data?.ok ?? true,
      roles: res.data?.data?.roles ?? [],
      allPermissions: res.data?.data?.allPermissions ?? [],
    };
  },

  async updatePermissions(roleOrPayload: any, moduleName?: string, accessLevel?: string) {
    const body =
      typeof roleOrPayload === 'string'
        ? { roleId: roleOrPayload, module: moduleName, access: accessLevel }
        : roleOrPayload;
    const res = await apiClient<any>('/access-levels', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || 'Failed to update permissions' };
  },
};

// 10. Modules & Settings
export const settingsService = {
  async getModules() {
    const res = await apiClient<any>('/modules', { method: 'GET' });
    return res.data?.data ?? [];
  },

  async toggleModule(key: string, enabled: boolean) {
    const res = await apiClient<any>('/modules', {
      method: 'PATCH',
      body: JSON.stringify({ key, enabled }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to toggle module' };
  },

  async toggleFeature(featureKey: string, enabled: boolean, moduleKey?: string) {
    const res = await apiClient<any>('/modules', {
      method: 'PATCH',
      body: JSON.stringify({ featureKey, enabled, moduleKey }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to toggle feature' };
  },

  async getCompanySettings() {
    const res = await apiClient<any>('/settings', { method: 'GET' });
    return res.data?.data ?? null;
  },

  async updateCompanySettings(payload: any) {
    const res = await apiClient<any>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || 'Failed to save settings', fieldErrors: res.fieldErrors };
  },
};

// 11. Billing & ID Card & Documents & Audit & Account
/**
 * The company's subscription, read from the database by the server
 * (apps/web/src/lib/billing/subscription-status.ts). Plans are bought on
 * the website; the app only reads this and never sells.
 */
export interface SubscriptionStatus {
  state: 'internal' | 'trial' | 'trial_ended' | 'paid' | 'grace' | 'lapsed';
  paused: boolean;
  plan: { key: string; name: string } | null;
  cycle: 'MONTHLY' | 'ANNUAL' | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  pausesAt: string | null;
  daysLeft: number | null;
  graceDays: number;
  canManageBilling: boolean;
  lastPayment: {
    status: 'CREATED' | 'PAID' | 'FAILED';
    planName: string;
    totalPaise: number;
    invoiceNumber: string | null;
    paidAt: string | null;
    note: string | null;
  } | null;
  checkedAt: string;
}

export const subscriptionService = {
  async getStatus(): Promise<{ ok: true; data: SubscriptionStatus } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; data?: SubscriptionStatus; error?: string }>('/billing', { method: 'GET' });
    if (res.data?.ok && res.data.data) return { ok: true, data: res.data.data };
    return { ok: false, error: res.error || res.data?.error || "Couldn't load the plan." };
  },
};

export const featureService = {

  async getIdCardConfig() {
    const res = await apiClient<any>('/idcard', { method: 'GET' });
    return res.data?.data ?? null;
  },

  async saveIdCardConfig(payload: any) {
    const res = await apiClient<any>('/idcard', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || 'Failed to save ID Card settings' };
  },

  async getDocuments(all?: boolean) {
    const res = await apiClient<any>('/documents', {
      method: 'GET',
      params: all ? { all: 'true' } : undefined,
    });
    return res.data?.data ?? [];
  },

  async uploadDocument(first: any, typeParam?: string, issueDate?: string) {
    const payload =
      typeof first === 'object'
        ? {
            title: first.name || first.title || first.fileName,
            name: first.name || first.title || first.fileName,
            type: first.type || first.kind || 'ID Proof',
            kind: first.kind || first.type || 'ID Proof',
            fileName: first.fileName || first.name,
            mime: first.mime,
            sizeBytes: first.sizeBytes,
            url: first.url,
            path: first.path || first.url,
            publicId: first.publicId,
          }
        : { title: first, name: first, type: typeParam || 'ID Proof', kind: typeParam || 'ID Proof', issueDate };

    const res = await apiClient<any>('/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.document ?? res.data.data };
    }
    return { ok: false, success: false, error: res.error || 'Failed to upload document' };
  },

  async deleteDocument(id: string) {
    const res = await apiClient<any>(`/documents?id=${id}`, {
      method: 'DELETE',
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || 'Failed to delete document' };
  },

  async getAuditLogs(category?: string) {
    const res = await apiClient<any>('/audit', {
      method: 'GET',
      params: category && category !== 'all' ? { category } : undefined,
    });
    return {
      events: res.data?.data ?? [],
      categories: res.data?.categories ?? [],
      totalCount: res.data?.totalCount ?? 0,
    };
  },

  async getAccount() {
    const res = await apiClient<any>('/account', { method: 'GET' });
    return res.data?.data ?? null;
  },

  /** Your name. The mobile number is locked: it changes only through "Request number change". */
  async updateAccount(payload: { name?: string }) {
    const res = await apiClient<any>('/account', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, data: res.data.data };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to update personal details', fieldErrors: res.fieldErrors };
  },

  /**
   * "Add an email" for a mobile-only account: the server mails a link to it;
   * the email becomes theirs only when they open it.
   */
  async addEmail(email: string): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
    const res = await apiClient<{ ok: boolean; message?: string; error?: string }>('/account/email', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (res.data?.ok) return { ok: true, message: res.data.message || 'Check your inbox.' };
    return { ok: false, error: res.error || res.data?.error || "Couldn't send the email. Try again." };
  },

  async changePassword(currentPassword: string, newPassword: string, confirmPassword?: string) {
    const res = await apiClient<any>('/account', {
      method: 'PUT',
      body: JSON.stringify({ action: 'change-password', currentPassword, newPassword, confirmPassword }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Password update failed', fieldErrors: res.fieldErrors };
  },

  async updateProfilePhoto(photoPath: string) {
    const res = await apiClient<any>('/account', {
      method: 'PUT',
      body: JSON.stringify({ action: 'update-photo', photoPath }),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, photoUrl: res.data.photoUrl };
    }
    return { ok: false, success: false, error: res.error || res.data?.error || 'Failed to update photo' };
  },

  async getConsentStanding() {
    const res = await apiClient<any>('/consent', { method: 'GET' });
    if (!res.data?.ok) throw new Error(res.error || 'Consent standing unavailable');
    return {
      accepted: Boolean(res.data?.accepted),
      consent: res.data?.consent ?? null,
      /**
       * Every notice that applies to this person, in full, and where they
       * stand on it — or null when they can't all be shown in full (a
       * notice with no version or text hash, or an older server).
       */
      documents: parseAppNotices<{
        state: 'current' | 'outdated' | 'withdrawn' | 'missing';
        grantedAt: string | null;
        granted: string[];
      }>(res.data?.documents),
      /** Notices still needing a decision, each with its purposes. */
      notices: (res.data?.notices ?? []) as Array<{
        key: string;
        title: string;
        purposes: Array<{ key: string; label: string; required: boolean }>;
      }>,
    };
  },

  /**
   * `choices`: the purposes ticked per notice — what the server records as
   * granted. `shown`: which version of each notice was on screen; the server
   * records nothing against any other text (409 NOTICE_CHANGED).
   */
  async recordConsent(payload: { choices: Record<string, string[]>; shown: ShownNotices }) {
    const res = await apiClient<any>('/consent', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
    if (res.data?.ok) {
      return { ok: true, success: true, message: res.data.message, consent: res.data.consent };
    }
    return {
      ok: false,
      success: false,
      error: res.error || res.data?.error || 'Failed to record consent',
      code: (res.code ?? res.data?.code) as string | undefined,
    };
  },
};

// 12. Audit & Activity Service
export const auditService = {
  getAuditLogs: featureService.getAuditLogs,
};

export interface DataRequestItem {
  id: string;
  type: string;
  label: string;
  accountDeletion: boolean;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'REJECTED';
  createdAt: string;
  dueAt: string;
  response: string | null;
}

// 13. Data requests — the in-app account deletion pathway.
// The server records the request; Flowacord staff carry out the deletion.
export const dataRequestService = {
  async list(): Promise<{ ok: boolean; requests: DataRequestItem[]; error?: string }> {
    const res = await apiClient<any>('/data-requests', { method: 'GET' });
    if (res.data?.ok) {
      return { ok: true, requests: (res.data.data ?? []) as DataRequestItem[] };
    }
    return { ok: false, requests: [], error: res.error || res.data?.error || 'Could not load your requests.' };
  },

  async requestAccountDeletion(reason?: string) {
    const res = await apiClient<any>('/data-requests', {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || undefined }),
    });
    if (res.data?.ok) {
      return {
        ok: true,
        existing: Boolean(res.data.existing),
        message: res.data.message as string,
        dueAt: res.data.data?.dueAt as string | undefined,
      };
    }
    return { ok: false, error: res.error || res.data?.error || 'Could not send your request.', fieldErrors: res.fieldErrors };
  },
};

export interface WorkspaceItem {
  id: string;
  name: string;
  slug: string;
  plan: string;
  role: {
    id: string;
    key: string;
    name: string;
  };
  isOwner: boolean;
  isActive: boolean;
}

// 13. Workspace / Multi-Tenant Service
export const workspaceService = {
  async listWorkspaces(): Promise<WorkspaceItem[]> {
    const res = await apiClient<{ ok: boolean; tenants: WorkspaceItem[] }>('/tenants', { method: 'GET' });
    return res.data?.tenants || [];
  },

  async createWorkspace(payload: {
    companyName: string;
    industry?: string;
    teamSize?: string;
    city?: string;
    state?: string;
    /** The owner's DPDP consent for the new company (required by the server). */
    dpdpConsent: boolean;
  }) {
    const res = await apiClient<{ ok: boolean; message?: string; tenant?: any }>('/tenants', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.data?.ok) {
      return { ok: true, message: res.data.message, tenant: res.data.tenant };
    }
    return { ok: false, error: res.error || 'Failed to create workspace', fieldErrors: res.fieldErrors };
  },
};


