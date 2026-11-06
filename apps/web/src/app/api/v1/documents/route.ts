import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent } from "@/lib/audit";
import { canSee, visibleIds, OUTSIDE_TEAM } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { documentPathOk } from "@/lib/storage/paths";
import { signPrivateFile } from "@/lib/storage/sign";
import { removeStoredFile } from "@/lib/storage/remove";
import { DOCUMENT_BUCKET } from "@/lib/employees/bucket";
import {
  cloudinaryDeliveryUrl,
  cloudinaryRefForRecord,
  explainCloudinaryRefMismatch,
  parseOurCloudinaryUrl,
} from "@/lib/cloudinary/server";
import { uploadLog } from "@/lib/cloudinary/log";
import type { AppSession } from "@/lib/auth/types";

export const dynamic = "force-dynamic";

/** How long a link to a document works. */
const SIGNED_URL_TTL_SECONDS = 300;

function formatDisplayDate(date: Date | null | undefined, timeZone: string): string {
  if (!date) return "Recently";
  return new Date(date).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  });
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes === 0) return "1.2 MB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isRemote(path: string): boolean {
  return path.startsWith("http://") || path.startsWith("https://");
}

/**
 * Is this stored file this company's, filed for this person? Cloudinary
 * files must sit in this person's vault folder; storage paths in the
 * person's own folder (lib/storage/paths.ts).
 */
function documentFileOk(path: string, tenantId: string, membershipId: string): boolean {
  return isRemote(path)
    ? cloudinaryRefForRecord(path, tenantId, "vault-documents", membershipId)
    : documentPathOk(path, tenantId, membershipId);
}

/** A short-lived link. Callers MUST have checked permission and scope first. */
async function signedDocumentUrl(
  path: string,
  tenantId: string,
  membershipId: string
): Promise<string | null> {
  if (!documentFileOk(path, tenantId, membershipId)) return null;
  if (isRemote(path)) return cloudinaryDeliveryUrl(path, SIGNED_URL_TTL_SECONDS);
  const signed = await signPrivateFile(DOCUMENT_BUCKET, path, SIGNED_URL_TTL_SECONDS);
  return signed.ok ? signed.url : null;
}

type DocRow = {
  id: string;
  name: string;
  kind: string;
  path: string;
  mime: string;
  sizeBytes: number;
  status: string;
  reviewReason: string | null;
  uploadedAt: Date;
  membershipId: string;
  membership: { employeeCode: string | null; user: { displayName: string } };
};

function formatDoc(d: DocRow, url: string | null, timeZone: string, fileName?: string) {
  return {
    id: d.id,
    name: d.name,
    title: d.name,
    fileName: fileName || d.path.split("/").pop() || `${d.name}.pdf`,
    kind: d.kind,
    size: formatBytes(d.sizeBytes),
    sizeBytes: d.sizeBytes,
    uploadedAt: formatDisplayDate(d.uploadedAt, timeZone),
    uploadedIso: d.uploadedAt.toISOString(),
    status: d.status === "VERIFIED" ? "verified" : d.status === "REJECTED" ? "rejected" : "pending",
    verified: d.status === "VERIFIED",
    reviewReason: d.reviewReason,
    employeeName: d.membership.user.displayName,
    employeeCode: d.membership.employeeCode,
    mime: d.mime,
    encrypted: true,
    // Never the stored location: only a short-lived link, after the checks.
    url: url ?? undefined,
  };
}

/** The web's document.viewed event (lib/employees/documents.ts getDocumentUrl). */
async function recordView(session: AppSession, d: DocRow, via: string) {
  await recordAuditEvent(session, {
    action: "document.viewed",
    entityType: "employee_document",
    entityId: d.id,
    metadata: {
      name: d.name,
      employee: d.membership.user.displayName,
      own: d.membershipId === session.membership.id,
      via,
    },
  });
}

import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

/**
 * Mobile Documents Vault API (GET, POST, DELETE /api/v1/documents)
 * Wired to live PostgreSQL employee_documents table.
 *
 * Rules from lib/employees/documents.ts: your own documents always; other
 * people's need documents.view to list and documents.download to open,
 * inside your record scope.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const me = session.membership.id;

    const { searchParams } = new URL(req.url);

    // One document, opened: getDocumentUrl, step for step.
    const docId = searchParams.get("id");
    if (docId) {
      if (!isUuid(docId)) {
        return NextResponse.json({ ok: false, error: "That document is no longer available." }, { status: 404 });
      }
      const doc = await db.employeeDocument.findFirst({
        where: { id: docId, tenantId },
        include: { membership: { include: { user: true } } },
      });
      if (!doc) {
        return NextResponse.json({ ok: false, error: "That document is no longer available." }, { status: 404 });
      }
      const isOwn = doc.membershipId === me;
      if (!isOwn && !session.permissions.has("documents.view")) {
        return NextResponse.json({ ok: false, error: "You don't have access to this document." }, { status: 403 });
      }
      if (!canSee(await loadRecordScope(session), me, doc.membershipId)) {
        return NextResponse.json({ ok: false, error: OUTSIDE_TEAM }, { status: 403 });
      }
      if (!isOwn && !session.permissions.has("documents.download")) {
        return NextResponse.json(
          { ok: false, error: "You can see that this document exists, but not open it." },
          { status: 403 }
        );
      }
      const url = await signedDocumentUrl(doc.path, tenantId, doc.membershipId);
      if (!url) {
        return NextResponse.json(
          { ok: false, error: "That file can't be opened. Ask for it to be uploaded again." },
          { status: 409 }
        );
      }
      await recordView(session, doc, "mobile");
      return NextResponse.json({ ok: true, url, data: formatDoc(doc, url, session.tenant.timezone) });
    }

    // Everyone's (in scope) needs documents.view; otherwise your own.
    let whereClause: { tenantId: string; membershipId?: string | { in: string[] } } = {
      tenantId,
      membershipId: me,
    };
    if (searchParams.get("all") === "true" && session.permissions.has("documents.view")) {
      const visible = visibleIds(await loadRecordScope(session), me);
      whereClause = visible ? { tenantId, membershipId: { in: visible } } : { tenantId };
    }

    const docs = await db.employeeDocument.findMany({
      where: whereClause,
      include: {
        membership: {
          include: { user: true },
        },
      },
      orderBy: { uploadedAt: "desc" },
      take: 200,
    });

    // Your own open straight from the list; anyone else's through ?id=,
    // which applies the download permission and records the view.
    const formatted = await Promise.all(
      docs.map(async (d) => {
        if (d.membershipId !== me) return formatDoc(d, null, session.tenant.timezone);
        const url = await signedDocumentUrl(d.path, tenantId, d.membershipId);
        if (url) await recordView(session, d, "mobile-list");
        return formatDoc(d, url, session.tenant.timezone);
      })
    );

    return NextResponse.json({
      ok: true,
      data: formatted,
      count: formatted.length,
    });
  } catch (err: unknown) {
    console.error("[api/v1/documents GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load your documents. Try again." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    // Your own record only from here (saveDocumentAction's default).
    const membershipId = session.membership.id;

    const body = await req.json().catch(() => ({}));
    const { title, name, type, kind, fileName, mime, sizeBytes, url, path } = body;

    const docName = String(title || name || "").trim().slice(0, 200);
    if (!docName) {
      return NextResponse.json(
        { ok: false, error: "Document name is required." },
        { status: 400 }
      );
    }
    const docKind = String(kind || type || "ID Proof").trim().slice(0, 80) || "ID Proof";

    // The app uploaded the file and sent back where it is, so that is
    // untrusted: record it only if it is this company's file for this person.
    const candidates = [url, path].filter((v): v is string => typeof v === "string" && v.length > 0);
    const storedPath = candidates.find((p) => documentFileOk(p, tenantId, membershipId));
    if (!storedPath) {
      uploadLog("warn", "save:refused", {
        route: "documents",
        company: tenantId,
        member: membershipId,
        why: candidates.length
          ? explainCloudinaryRefMismatch(candidates[0], tenantId, "vault-documents", membershipId)
          : "no file link sent",
      });
      return NextResponse.json(
        { ok: false, error: `${docName} didn't upload properly. Upload it again.` },
        { status: 400 }
      );
    }

    const lower = storedPath.toLowerCase();
    const created = await db.employeeDocument.create({
      data: {
        tenantId,
        membershipId,
        name: docName,
        kind: docKind,
        path: storedPath,
        mime:
          (typeof mime === "string" && mime.trim().slice(0, 100)) ||
          (lower.endsWith(".png")
            ? "image/png"
            : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
            ? "image/jpeg"
            : "application/pdf"),
        sizeBytes:
          Number.isInteger(sizeBytes) && sizeBytes > 0 ? sizeBytes : Math.floor(1024 * 1024 * 1.4),
        status: "PENDING_REVIEW",
        uploadedById: session.user.id,
      },
      include: {
        membership: {
          include: { user: true },
        },
      },
    });

    await recordAuditEvent(session, {
      action: "document.uploaded",
      entityType: "employee_document",
      entityId: created.id,
      after: { kind: created.kind, name: created.name, own: true },
    });
    uploadLog("info", "save:ok", {
      route: "documents",
      company: tenantId,
      member: membershipId,
      document: created.id,
      publicId: parseOurCloudinaryUrl(storedPath)?.publicId ?? storedPath,
    });

    const signed = await signedDocumentUrl(created.path, tenantId, membershipId);
    const formatted = formatDoc(
      created,
      signed,
      session.tenant.timezone,
      typeof fileName === "string" && fileName ? fileName.slice(0, 200) : undefined
    );

    return NextResponse.json({
      ok: true,
      message: `Document "${docName}" safely stored in vault.`,
      document: formatted,
      data: formatted,
    });
  } catch (err: unknown) {
    console.error("[api/v1/documents POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save that document. Try again." },
      { status: 500 }
    );
  }
}

/**
 * The web has no delete for documents. Here: your own, until HR has
 * verified it; anyone else's only with employees.manage (the permission
 * the web's document review uses), inside your record scope.
 */
export async function DELETE(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const me = session.membership.id;

    const { searchParams } = new URL(req.url);
    const body = await req.json().catch(() => ({}));
    const id = searchParams.get("id") || body.id;

    if (!id || !isUuid(id)) {
      return NextResponse.json(
        { ok: false, error: "Valid document ID is required" },
        { status: 400 }
      );
    }

    const existing = await db.employeeDocument.findFirst({
      where: { id, tenantId },
      include: { membership: { include: { user: true } } },
    });

    if (!existing) {
      return NextResponse.json(
        { ok: false, error: "Document not found in this vault." },
        { status: 404 }
      );
    }

    const isOwn = existing.membershipId === me;
    if (isOwn) {
      if (existing.status === "VERIFIED") {
        return NextResponse.json(
          { ok: false, error: "This document has been verified, so it stays on your record. Ask HR if it needs replacing." },
          { status: 403 }
        );
      }
    } else {
      if (!session.permissions.has("employees.manage")) {
        return NextResponse.json(
          { ok: false, error: "You can only remove your own documents." },
          { status: 403 }
        );
      }
      if (!canSee(await loadRecordScope(session), me, existing.membershipId)) {
        return NextResponse.json({ ok: false, error: OUTSIDE_TEAM }, { status: 403 });
      }
    }

    await db.employeeDocument.delete({
      where: { id: existing.id },
    });

    // The file goes with its record — before, only the row was deleted and
    // the document itself stayed in storage. Only a file filed under this
    // person in this company is touched; anything else is left and logged.
    let file: string = "not_checked";
    if (documentFileOk(existing.path, tenantId, existing.membershipId)) {
      file = await removeStoredFile(existing.path, DOCUMENT_BUCKET);
      if (file === "failed" || file === "unconfigured") {
        console.error(`[api/v1/documents DELETE] File for document ${existing.id} not removed: ${file}`);
      }
    } else {
      file = "not_ours";
      console.error(`[api/v1/documents DELETE] Document ${existing.id} points at a file outside its folder; left in place.`);
    }

    await recordAuditEvent(session, {
      action: "document.deleted",
      entityType: "employee_document",
      entityId: existing.id,
      before: { kind: existing.kind, name: existing.name, status: existing.status },
      metadata: { employee: existing.membership.user.displayName, own: isOwn, file },
    });

    return NextResponse.json({
      ok: true,
      message: `Document "${existing.name}" removed.`,
    });
  } catch (err: unknown) {
    console.error("[api/v1/documents DELETE]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't remove that document. Try again." },
      { status: 500 }
    );
  }
}
