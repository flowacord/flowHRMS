"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { checkAccess } from "@/lib/authz/guard";
import { notify } from "@/lib/notifications";
import { resolveActionRequest } from "@/lib/actions/service";
import { formatClockTime, MAX_OPEN_VISIT_HOURS } from "@/lib/attendance/policy";
import type { AppSession } from "@/lib/auth/types";
import { loadTripPerson } from "./audience";
import { informManager, TRIP_SUBJECT, tripHref } from "./nudges";
import { dateKeyIn, firstName, mayDecideTrip, NOTE_MAX, zonedDateTime } from "./state";
import {
  arrive,
  backAtOffice,
  goingOut,
  leave,
  refresh,
  type ArriveInput,
  type TapInput,
  type LeaveInput,
  type TapResult,
} from "./taps";

/**
 * Field visits from the website. The taps themselves live in ./taps.ts,
 * shared with the app's /api/v1/field-visits routes; a manager's decision
 * and a person's correction are here.
 */

export type ActionResult = TapResult;

/** The signed-in person, if field visits are on for their company. */
async function fieldSession(): Promise<{ ok: true; session: AppSession } | { ok: false; error: string }> {
  const { session, decision } = await checkAccess({ module: "FIELD_VISITS" });
  if (!decision.allowed) {
    return { ok: false, error: decision.message ?? "Field visits aren't switched on for your company." };
  }
  return { ok: true, session };
}

export async function goingOutAction(input: TapInput): Promise<ActionResult> {
  const who = await fieldSession();
  return who.ok ? goingOut(who.session, input) : who;
}

export async function arriveAction(input: ArriveInput): Promise<ActionResult> {
  const who = await fieldSession();
  return who.ok ? arrive(who.session, input) : who;
}

export async function leaveAction(input: LeaveInput): Promise<ActionResult> {
  const who = await fieldSession();
  return who.ok ? leave(who.session, input) : who;
}

export async function backAtOfficeAction(input: TapInput): Promise<ActionResult> {
  const who = await fieldSession();
  return who.ok ? backAtOffice(who.session, input) : who;
}

// ------------------------------------------------------------ decide

const decideSchema = z.object({
  tripId: z.string().uuid(),
  decision: z.enum(["APPROVED", "DECLINED"]),
  reason: z.string().trim().max(500).optional(),
});

/** The reporting manager's answer (§4). Declining needs a reason, read word for word. */
export async function decideTripAction(input: z.input<typeof decideSchema>): Promise<ActionResult> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That decision could not be read. Try again." };
  const { session, decision } = await checkAccess({ module: "FIELD_VISITS" });
  if (!decision.allowed) return { ok: false, error: decision.message ?? "Field visits aren't switched on." };

  const db = getDb();
  const trip = await db.fieldTrip.findFirst({ where: { id: parsed.data.tripId, tenantId: session.tenant.id } });
  if (!trip) return { ok: false, error: "That trip is no longer available." };
  const person = await loadTripPerson(session.tenant.id, trip.membershipId);
  if (
    !person ||
    !mayDecideTrip({
      viewerMembershipId: session.membership.id,
      viewerSeesEveryone: session.permissions.has("fieldvisits.view"),
      person,
    })
  ) {
    return { ok: false, error: "Only their reporting manager or department head can decide this trip." };
  }
  const first = firstName(person.displayName);
  if (trip.approval === "NOT_NEEDED") return { ok: false, error: "This trip doesn't need approval." };
  if (trip.approval !== "PENDING") return { ok: false, error: "Someone has already decided this trip." };
  const reason = parsed.data.reason?.trim() || null;
  if (parsed.data.decision === "DECLINED" && !reason) {
    return { ok: false, error: `Say why — ${first} reads it word for word.` };
  }

  const { count } = await db.fieldTrip.updateMany({
    where: { id: trip.id, tenantId: session.tenant.id, approval: "PENDING" },
    data: {
      approval: parsed.data.decision,
      approvalDecidedById: session.user.id,
      approvalDecidedAt: new Date(),
      approvalReason: reason,
    },
  });
  if (count === 0) return { ok: false, error: "Someone has already decided this trip." };

  const approved = parsed.data.decision === "APPROVED";
  await resolveActionRequest({
    tenantId: session.tenant.id,
    subjectType: TRIP_SUBJECT,
    subjectId: trip.id,
    resolvedByUserId: session.user.id,
    resolution: approved ? "Approved" : `Declined: ${reason}`,
  });
  await recordAuditEvent(session, {
    action: approved ? "field_visits.trip_approved" : "field_visits.trip_declined",
    entityType: "field_trip",
    entityId: trip.id,
    reason: reason ?? undefined,
    before: { approval: "PENDING" },
    after: { approval: parsed.data.decision },
  });
  if (person.userId !== session.user.id) {
    await notify.fieldVisit(
      session.tenant.id,
      [person.userId],
      approved ? "Your trip was approved" : "Your trip was declined",
      approved
        ? `Went out at ${formatClockTime(trip.startedAt, session.tenant.timezone)}.`
        : `${reason} It won't count towards travel allowance.`,
      tripHref(trip.id),
    );
  }
  refresh(trip.id);

  return {
    ok: true,
    message: approved ? "Trip approved." : "Trip declined.",
    detail: approved ? undefined : `${first} has been told why.`,
  };
}

// ------------------------------------------------------------ correct

const correctSchema = z.object({
  visitId: z.string().uuid(),
  /** HH:mm in the company's timezone. */
  leftTime: z.string().regex(/^\d{2}:\d{2}$/, "Give a time like 18:30."),
  reason: z.string().trim().min(1, "Say what happened.").max(300),
});

/**
 * A visit left open when the day closed (§3). The person says when they
 * left and why; it is recorded as corrected — visibly, with the reason —
 * and their reporting manager is told. No distance is invented for it.
 */
export async function correctVisitAction(input: z.input<typeof correctSchema>): Promise<ActionResult> {
  const parsed = correctSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the correction." };
  }
  const { session, decision } = await checkAccess({ module: "FIELD_VISITS" });
  if (!decision.allowed) return { ok: false, error: decision.message ?? "Field visits aren't switched on." };

  const db = getDb();
  const tz = session.tenant.timezone;
  const visit = await db.fieldVisit.findFirst({
    where: { id: parsed.data.visitId, tenantId: session.tenant.id, membershipId: session.membership.id },
  });
  if (!visit) return { ok: false, error: "That visit is no longer available." };
  if (visit.endKind !== "NOT_RECORDED") return { ok: false, error: "This visit already has a time it ended." };

  let leftAt = zonedDateTime(dateKeyIn(visit.arrivedAt, tz), parsed.data.leftTime, tz);
  if (leftAt <= visit.arrivedAt) leftAt = new Date(leftAt.getTime() + 24 * 3_600_000); // after midnight
  if (leftAt.getTime() - visit.arrivedAt.getTime() > MAX_OPEN_VISIT_HOURS * 3_600_000) {
    return { ok: false, error: `That's more than ${MAX_OPEN_VISIT_HOURS} hours after you arrived. Check the time.` };
  }
  if (leftAt > new Date()) return { ok: false, error: "That time hasn't happened yet." };

  const reason = parsed.data.reason;
  const { count } = await db.fieldVisit.updateMany({
    where: { id: visit.id, endKind: "NOT_RECORDED" },
    data: {
      leftAt,
      endKind: "CORRECTED",
      note: [visit.note, `Left time corrected: ${reason}`].filter(Boolean).join(" · ").slice(0, NOTE_MAX + 120),
    },
  });
  if (count === 0) return { ok: false, error: "This visit already has a time it ended." };

  await recordAuditEvent(session, {
    action: "field_visits.visit_corrected",
    entityType: "field_visit",
    entityId: visit.id,
    reason,
    after: { leftAt: leftAt.toISOString() },
  });
  const person = await loadTripPerson(session.tenant.id, session.membership.id);
  if (person) {
    await informManager(session, person, visit.tripId, {
      title: `${firstName(person.displayName)} corrected a visit`.slice(0, 60),
      body: `${visit.placeName}: left at ${formatClockTime(leftAt, tz)} — ${reason}`,
    });
  }
  refresh(visit.tripId);

  return {
    ok: true,
    message: `Recorded: you left ${visit.placeName} at ${formatClockTime(leftAt, tz)}.`,
    detail: "It shows as corrected, with your reason. Your reporting manager has been told.",
  };
}
