import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getAppSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { FlowHRMSLockup } from "@/components/brand/FlowHRMSWordmark";
import { OnboardingForm } from "./OnboardingForm";

export const metadata: Metadata = {
  title: "Get Started · Workspace Setup",
  description: "Create or join your FlowHRMS company workspace.",
};

export default async function OnboardingPage() {
  // If user already has an active workspace membership, send them directly to the app
  const session = await getAppSession();
  if (session) {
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
  let dbUser = await db.user.findFirst({
    where: {
      OR: [
        { authUserId: authUser.id },
        ...(authUser.email ? [{ email: { equals: authUser.email, mode: "insensitive" as const } }] : []),
      ],
    },
  });

  const displayName = dbUser?.displayName || authUser.user_metadata?.name || authUser.email?.split("@")[0] || "User";
  const email = dbUser?.email || authUser.email || "";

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
