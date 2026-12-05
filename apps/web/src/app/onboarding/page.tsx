import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getAppSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { isHiddenSignInAddress, signedInLabel } from "@/lib/auth/sign-in-identifier";
import { FlowHRMSLockup } from "@/components/brand/FlowHRMSWordmark";
import { OnboardingForm } from "./OnboardingForm";

export const metadata: Metadata = {
  title: "Get Started · Workspace Setup",
  description: "Create or join your FlowHRMS company workspace.",
};

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string }>;
}) {
  // Someone who already works somewhere goes straight to the app — unless
  // they asked to add another company ("Create workspace" in the switcher).
  const session = await getAppSession();
  const addingCompany = (await searchParams).new === "1";
  if (session && !addingCompany) {
    redirect("/");
  }

  // Ensure user is authenticated in Supabase
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    redirect("/sign-in");
  }

  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();

  if (!authUser) {
    redirect("/sign-in");
  }

  const db = getDb();
  const dbUser = await db.user.findUnique({
    where: { authUserId: authUser.id },
  });

  // People with no email sign in through a hidden Supabase address
  // (<id>@no-email.flowhrms.invalid): it is never shown, not even its first part.
  const realAuthEmail = authUser.email && !isHiddenSignInAddress(authUser.email) ? authUser.email : null;
  const displayName = dbUser?.displayName || authUser.user_metadata?.name || realAuthEmail?.split("@")[0] || "User";
  const email = signedInLabel({ email: dbUser?.email, authEmail: authUser.email, phone: dbUser?.phone });

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50">
      {/* Navigation Header */}
      <header className="border-b border-slate-200/80 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <Link href="/" aria-label="FlowHRMS">
            <FlowHRMSLockup height={28} tone="light" />
          </Link>
          <div className="text-xs font-medium text-slate-500">
            FlowHRMS Multi-Tenant Cloud
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-12 sm:px-6">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Welcome to FlowHRMS, {displayName}
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Let&apos;s get your workplace set up. Create a new company or join an existing workspace.
          </p>
        </div>

        <OnboardingForm userEmail={email} userName={displayName} />
      </main>
    </div>
  );
}
