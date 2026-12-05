import type { Metadata } from "next";
import { requireSession } from "@/lib/authz/guard";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { listDecidableMobileChanges } from "@/lib/users/mobile-change/pending";
import { MobileChangeQueue } from "@/components/users/MobileChangeQueue";

export const metadata: Metadata = { title: "Number changes" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Number changes: the mobile-number requests in this company that the
 * person looking may decide now. A tile links here with ?request=<id>,
 * which brings that one into view. The list comes from their current role
 * and reporting line, so someone who became an approver after a request
 * was raised still finds it. Numbers are masked.
 */
export default async function MobileChangesPage({
  searchParams,
}: {
  searchParams: Promise<{ request?: string | string[] }>;
}) {
  const session = await requireSession();
  const { request } = await searchParams;
  const raw = Array.isArray(request) ? request[0] : request;
  const highlight = raw && UUID.test(raw) ? raw : null;

  const items = devFixtureOffline() ? [] : await listDecidableMobileChanges(session);
  const raisedOn = (d: Date) =>
    new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: session.tenant.timezone }).format(d);

  return (
    <div className="flex flex-col gap-5">
      <h1 className="mt-2 font-heading text-h1 text-text-primary">Number changes</h1>
      {highlight && !items.some((i) => i.requestId === highlight) && (
        <Alert variant="info" title="That request is no longer waiting.">
          It may have been decided, withdrawn, or is not one you can decide.
        </Alert>
      )}
      <section aria-labelledby="mobile-changes-waiting">
        <h2 id="mobile-changes-waiting" className="mb-3 font-heading text-h2 text-text-primary">
          Waiting ({items.length})
        </h2>
        {items.length === 0 ? (
          <Card flush>
            <EmptyState
              title="No number changes waiting."
              body="Requests you can decide appear here."
            />
          </Card>
        ) : (
          <MobileChangeQueue
            highlight={highlight}
            items={items.map((i) => ({
              requestId: i.requestId,
              tenantId: i.tenantId,
              displayName: i.displayName,
              oldPhone: i.oldPhone,
              newPhone: i.newPhone,
              reason: i.reason,
              requestedByName: i.requestedByName,
              raisedOn: raisedOn(i.createdAt),
            }))}
          />
        )}
      </section>
    </div>
  );
}
