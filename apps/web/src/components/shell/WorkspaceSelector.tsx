"use client";

import { useState, useRef, useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { switchWorkspaceAction } from "@/lib/auth/workspace-actions";
import type { AvailableWorkspace } from "@/lib/auth/types";
import { cn } from "@/lib/cn";

interface WorkspaceSelectorProps {
  currentTenantName: string;
  currentTenantId: string;
  logoUrl?: string | null;
  workspaces?: AvailableWorkspace[];
}

export function WorkspaceSelector({
  currentTenantName,
  currentTenantId,
  logoUrl = null,
  workspaces = [],
}: WorkspaceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  function handleSelectWorkspace(tenantId: string) {
    if (tenantId === currentTenantId || isPending) return;

    setSwitchingId(tenantId);
    startTransition(async () => {
      const res = await switchWorkspaceAction(tenantId);
      if (res.ok) {
        setIsOpen(false);
        router.refresh();
      } else {
        alert(res.error || "Could not switch workspace.");
        setSwitchingId(null);
      }
    });
  }

  const hasMultiple = workspaces && workspaces.length > 1;

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className={cn(
          "group flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors",
          "hover:bg-surface-sunken focus:outline-none focus:ring-2 focus:ring-brand-primary/20",
          isOpen && "bg-surface-sunken"
        )}
        aria-expanded={isOpen}
        aria-haspopup="true"
        title="Switch Company Workspace"
      >
        {logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoUrl} alt="" className="h-6 w-auto max-w-[80px] shrink-0 object-contain" />
        ) : (
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand-primary/10 font-heading text-xs font-bold text-brand-primary">
            {currentTenantName.slice(0, 1).toUpperCase()}
          </div>
        )}

        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-text-primary group-hover:text-text-primary">
            {currentTenantName}
          </span>
          <svg
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-text-tertiary transition-transform duration-150",
              isOpen && "rotate-180 text-text-primary"
            )}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2.5"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {isOpen && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-1.5 w-72 rounded-xl border border-border-default bg-surface-default p-1.5 shadow-xl ring-1 ring-black/5 animate-in fade-in-0 zoom-in-95"
        >
          <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">
            Workspaces ({workspaces.length})
          </div>

          <div className="max-h-64 space-y-1 overflow-y-auto py-1">
            {workspaces.map((ws) => {
              const isActive = ws.tenantId === currentTenantId;
              const isSwitchingThis = switchingId === ws.tenantId;

              return (
                <button
                  key={ws.tenantId}
                  type="button"
                  onClick={() => handleSelectWorkspace(ws.tenantId)}
                  disabled={isActive || isPending}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                    isActive
                      ? "bg-brand-primary/5 font-semibold text-brand-primary cursor-default"
                      : "text-text-primary hover:bg-surface-sunken",
                    isPending && "opacity-60 cursor-not-allowed"
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={cn(
                        "flex h-7 w-7 shrink-0 items-center justify-center rounded-md font-heading text-xs font-bold",
                        isActive
                          ? "bg-brand-primary text-text-on-primary"
                          : "bg-surface-sunken text-text-secondary"
                      )}
                    >
                      {ws.tenantName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-text-primary">
                        {ws.tenantName}
                      </div>
                      <div className="truncate text-[11px] text-text-tertiary">
                        {ws.roleName || ws.roleKey}
                      </div>
                    </div>
                  </div>

                  {isSwitchingThis ? (
                    <svg className="h-4 w-4 animate-spin text-brand-primary" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                    </svg>
                  ) : isActive ? (
                    <svg className="h-4 w-4 shrink-0 text-brand-primary" fill="currentColor" viewBox="0 0 20 20">
                      <path
                        fillRule="evenodd"
                        d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                        clipRule="evenodd"
                      />
                    </svg>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="mt-1 border-t border-border-default pt-1.5">
            <Link
              href="/onboarding"
              onClick={() => setIsOpen(false)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-text-secondary hover:bg-surface-sunken hover:text-text-primary transition-colors"
            >
              <svg className="h-4 w-4 text-text-tertiary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              <span>Create or Join Company...</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
