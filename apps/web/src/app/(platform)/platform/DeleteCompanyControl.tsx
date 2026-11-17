"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { deleteCompanyAction } from "@/lib/platform/actions";
import { LockoutCodeModal } from "./LockoutCodeModal";

/**
 * Delete a company for good, from the companies list.
 *
 * The heaviest thing on the platform, so it asks the most: what goes and
 * what is kept, a reason, the company's slug typed again, and the code
 * emailed to info@flowacord.com (LockoutCodeModal). What it removes:
 * lib/platform/delete-company.ts.
 */
export function DeleteCompanyControl({
  tenantId,
  name,
  slug,
  people,
}: {
  tenantId: string;
  name: string;
  slug: string;
  people: number;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <IconButton label={`Delete ${name}`} variant="dangerGhost" size="sm" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" aria-hidden="true" />
      </IconButton>
      <LockoutCodeModal
        open={open}
        onClose={() => setOpen(false)}
        tenantId={tenantId}
        action="DELETE"
        title={`Delete ${name} for good?`}
        consequence="This can't be undone. Suspend instead if they might come back."
        consequenceDetail={
          <>
            Everything about {name} is deleted: its {people} {people === 1 ? "person" : "people"}, attendance, leave,
            tasks, payroll, expenses, field visits and routes, documents, photos and files, and the sign-ins of
            people who aren&apos;t in any other company.
          </>
        }
        typeToConfirm={slug}
        confirmLabel="Delete for good"
        cancelLabel="Keep the company"
        onConfirm={(codeId, code, typed) => deleteCompanyAction({ tenantId, confirmSlug: typed, codeId, code })}
      >
        <p className="mt-3 text-caption text-text-secondary">
          Kept, as the Privacy Policy says: payment records, consent records and data requests, and the security log
          for one year. Flowacord admins keep their own sign-in.
        </p>
      </LockoutCodeModal>
    </>
  );
}
