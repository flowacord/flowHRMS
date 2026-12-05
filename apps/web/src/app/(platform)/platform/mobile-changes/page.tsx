import type { Metadata } from "next";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { MobileChangeQueue } from "@/components/users/MobileChangeQueue";
import { listPlatformMobileChangeItems } from "@/lib/users/mobile-change/service";

export const metadata: Metadata = { title: "Mobile changes" };

/**
 * Number-change requests nobody in a company can decide (a sole Owner's own
 * number, a lone Admin): Flowacord decides them, one company's vote at a
 * time, with the vote's company. The numbers are masked. A platform admin
 * cannot decide a request about themselves or one they raised — the server
 * action refuses and its message is shown.
 */
export default async function PlatformMobileChangesPage() {
  await requirePlatformAdmin();
  const items = await listPlatformMobileChangeItems();
  const day = (d: Date) => d.toISOString().slice(0, 10);

  const raisers = await getDb().user.findMany({
    where: { id: { in: [...new Set(items.map((i) => i.requestedById))] } },
    select: { id: true, displayName: true },
  });
  const names = new Map(raisers.map((u) => [u.id, u.displayName]));
  return (
    <>
      <h1 className="font-heading text-h1 text-text-primary">Mobile changes</h1>
      <p className="mt-1 text-secondary text-text-secondary">
        {items.length > 0
          ? `${items.length} waiting for Flowacord. Nobody in the company can decide these.`
          : "Nothing waiting."}
      </p>
      <div className="mt-5 flex flex-col gap-3">
        {items.length === 0 ? (
          <Card>
            <EmptyState
              title="No number changes waiting."
              body="Requests the company cannot decide itself appear here."
            />
          </Card>
        ) : (
          <MobileChangeQueue
            highlight={null}
            items={items.map((i) => ({
              requestId: i.requestId,
              tenantId: i.tenantId,
              displayName: i.displayName,
              oldPhone: i.oldPhone,
              newPhone: i.newPhone,
              reason: i.reason,
              requestedByName: names.get(i.requestedById) ?? "A company member",
              raisedOn: day(i.createdAt),
              companyName: i.tenantName,
            }))}
          />
        )}
      </div>
    </>
  );
}
