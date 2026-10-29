import "server-only";

import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import type { AppSession } from "@/lib/auth/types";
import { emailConfigured, sendMail } from "@/lib/email/send";
import { type DataRequestTypeKey, dataRequestDueDate } from "./requests";

/**
 * Recording a data-rights request, shared by the web's Privacy & consent
 * actions and the mobile API (/api/v1/data-requests).
 *
 * Not in actions.ts: that file is "use server", and everything it exports
 * becomes an endpoint a browser can call. This takes a session as an
 * argument, so it must only ever be reached through a caller that has
 * already checked who is asking.
 */
export async function createDataRequest(input: {
  type: DataRequestTypeKey;
  details: string;
  session: AppSession;
}): Promise<{ id: string; dueAt: Date }> {
  const dueAt = dataRequestDueDate(new Date());
  const row = await getDb().dataRequest.create({
    data: {
      userId: input.session.user.id,
      email: input.session.user.email ?? "",
      tenantId: input.session.tenant.id,
      tenantName: input.session.tenant.name,
      type: input.type,
      details: input.details,
      dueAt,
    },
  });
  await recordAuditEvent(input.session, {
    action: "data_request.created",
    entityType: "data_request",
    entityId: row.id,
    metadata: { type: input.type },
  });
  if (emailConfigured() && process.env.SMTP_USER) {
    const lines = [
      `Type:    ${input.type}`,
      `From:    ${input.session.user.displayName} <${input.session.user.email ?? "no email"}>`,
      `Company: ${input.session.tenant.name}`,
      `Due by:  ${dueAt.toISOString().slice(0, 10)}`,
      "",
      input.details,
    ];
    await sendMail({
      to: process.env.SMTP_USER,
      subject: `FlowHRMS data request (${input.type}) — ${input.session.tenant.name}`,
      text: lines.join("\n"),
      html: `<pre style="font:14px ui-monospace,monospace">${lines
        .join("\n")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")}</pre>`,
    });
  }
  return { id: row.id, dueAt };
}
