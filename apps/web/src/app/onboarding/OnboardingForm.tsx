"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createCompanyAction } from "@/lib/auth/workspace-actions";
import { ConsentChecklist, allRequiredGranted } from "@/components/consent/ConsentChecklist";
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";

interface OnboardingFormProps {
  userEmail: string;
  userName: string;
}

export function OnboardingForm({ userEmail }: OnboardingFormProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"create" | "join">("create");

  // Create Workspace Form State
  const [companyName, setCompanyName] = useState("");
  const [industry, setIndustry] = useState("Logistics");
  const [teamSize, setTeamSize] = useState("15");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // The same two notices the trial sign-up (/start) asks for (DPDP Act s.6).
  const [accountConsent, setAccountConsent] = useState<string[]>([]);
  const [companyConsent, setCompanyConsent] = useState<string[]>([]);
  const consentReady =
    allRequiredGranted(CURRENT_DOCUMENTS.account_holder, accountConsent) &&
    allRequiredGranted(CURRENT_DOCUMENTS.customer_terms, companyConsent);

  // Join Workspace Form State
  const [inviteToken, setInviteToken] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);

    if (!companyName.trim()) {
      setCreateError("Please enter your company or business name.");
      return;
    }
    if (!consentReady) {
      setCreateError("Tick every box marked Required to continue.");
      return;
    }

    setIsCreating(true);
    try {
      const res = await createCompanyAction({
        companyName: companyName.trim(),
        industry,
        teamSize,
        city: city.trim() || undefined,
        state: state.trim() || undefined,
        consents: { account_holder: accountConsent, customer_terms: companyConsent },
      });

      if (!res.ok) {
        setCreateError(res.error || "Failed to create company workspace.");
        setIsCreating(false);
        return;
      }

      router.push(res.redirectTo || "/admin");
      router.refresh();
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : "Something went wrong.");
      setIsCreating(false);
    }
  }

  function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    setJoinError(null);

    const cleanToken = inviteToken.trim();
    if (!cleanToken) {
      setJoinError("Please paste your invitation code or link.");
      return;
    }

    // Extract token if user pasted full URL
    let token = cleanToken;
    if (cleanToken.includes("/invite/")) {
      const parts = cleanToken.split("/invite/");
      token = parts[parts.length - 1].split("?")[0];
    }

    router.push(`/invite/${encodeURIComponent(token)}`);
  }

  return (
    <div className="w-full max-w-[560px] rounded-2xl border border-slate-200 bg-white p-8 shadow-xl">
      {/* Tab Selection */}
      <div className="mb-8 flex rounded-xl bg-slate-100 p-1.5">
        <button
          type="button"
          onClick={() => setActiveTab("create")}
          className={`flex-1 rounded-lg py-2.5 text-center text-sm font-semibold transition-all ${
            activeTab === "create"
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          Create New Company
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("join")}
          className={`flex-1 rounded-lg py-2.5 text-center text-sm font-semibold transition-all ${
            activeTab === "join"
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          Join with Invite Link
        </button>
      </div>

      {activeTab === "create" ? (
        <form onSubmit={handleCreate} className="space-y-5">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Company / Legal Name *
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Acme Logistics Pvt Ltd"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-slate-300 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Industry
              </label>
              <select
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              >
                <option value="Logistics">Logistics & Supply</option>
                <option value="Manufacturing">Manufacturing</option>
                <option value="Retail">Retail & Trading</option>
                <option value="Services">Professional Services</option>
                <option value="Technology">Technology & Software</option>
                <option value="Healthcare">Healthcare & Pharma</option>
                <option value="Other">Other Industry</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Estimated Staff
              </label>
              <select
                value={teamSize}
                onChange={(e) => setTeamSize(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              >
                <option value="5">1 - 10 employees</option>
                <option value="15">11 - 25 employees</option>
                <option value="50">26 - 50 employees</option>
                <option value="100">51 - 200 employees</option>
                <option value="250">200+ employees</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                Operating City (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Jaipur"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                State (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Rajasthan"
                value={state}
                onChange={(e) => setState(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
            </div>
          </div>

          <div className="space-y-4">
            <p className="text-xs text-slate-600">
              Please read how your personal data is used and tick each box you agree to. Boxes
              marked Required are needed to run your account; the rest are your choice.
            </p>
            <ConsentChecklist
              doc={CURRENT_DOCUMENTS.account_holder}
              granted={accountConsent}
              onChange={setAccountConsent}
            />
            <ConsentChecklist
              doc={CURRENT_DOCUMENTS.customer_terms}
              granted={companyConsent}
              onChange={setCompanyConsent}
            />
            <p className="text-xs text-slate-500">
              Read the{" "}
              <Link href="/terms" target="_blank" className="text-indigo-600 hover:underline">
                Terms of Service
              </Link>{" "}
              and the{" "}
              <Link href="/privacy" target="_blank" className="text-indigo-600 hover:underline">
                Privacy Policy
              </Link>
              .
            </p>
          </div>

          {createError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700">
              {createError}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={isCreating || !consentReady}
              className="flex w-full items-center justify-center rounded-xl bg-indigo-600 py-3.5 text-sm font-semibold text-white shadow-md shadow-indigo-600/25 transition-all hover:bg-indigo-700 disabled:opacity-50"
            >
              {isCreating ? (
                <span className="inline-flex items-center gap-2">
                  <svg className="h-4 w-4 animate-spin text-white" viewBox="0 0 24 24" fill="none">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                  </svg>
                  Setting Up Workspace...
                </span>
              ) : (
                "Launch Company Workspace →"
              )}
            </button>
            <p className="mt-2 text-center text-xs text-slate-500">
              Starts with a {DEFAULT_TRIAL_DAYS}-day Pro trial with all features enabled.
            </p>
          </div>
        </form>
      ) : (
        <form onSubmit={handleJoin} className="space-y-5">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
              Invitation Code or Link
            </label>
            <p className="mb-2 text-xs text-slate-500">
              Paste the invite link or token you received from your employer.
            </p>
            <input
              type="text"
              required
              placeholder="e.g. https://hrms.flowacord.com/invite/... or token string"
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
          </div>

          {joinError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-red-700">
              {joinError}
            </div>
          )}

          <button
            type="submit"
            className="flex w-full items-center justify-center rounded-xl bg-slate-900 py-3.5 text-sm font-semibold text-white shadow-md transition-all hover:bg-slate-800"
          >
            Redeem Invitation Code →
          </button>
        </form>
      )}

      {/* Footer Account Details & Sign Out */}
      <div className="mt-8 flex items-center justify-between border-t border-slate-100 pt-5 text-xs text-slate-500">
        <div>
          {userEmail ? (
            <>
              Signed in as <span className="font-medium text-slate-800">{userEmail}</span>
            </>
          ) : null}
        </div>
        <form action="/auth/sign-out" method="post">
          <button
            type="submit"
            className="font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
          >
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
