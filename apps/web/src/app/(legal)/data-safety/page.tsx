import type { Metadata } from "next";
import {
  ButtonLink,
  Callout,
  DataTable,
  FactGrid,
  LegalHero,
  LegalSection,
  List,
  OnThisPage,
  RelatedPages,
  ReviewPanel,
  TextLink,
} from "@/components/legal/LegalPage";
import { CONTROLLER } from "@/lib/consent/documents";
import { DATA_REQUEST_DAYS } from "@/lib/consent/requests";
import { ANDROID_APP, SERVICE_PROVIDERS, SITE } from "@/lib/legal/play-pages";

export const metadata: Metadata = {
  title: "Data Safety",
  description:
    "A short summary of the data the FlowHRMS Android app handles, why, who processes it, how it is protected and how to delete it.",
  alternates: { canonical: `${SITE}/data-safety` },
};

const SECTIONS = [
  { id: "about", label: "About this page" },
  { id: "data", label: "Data the app handles" },
  { id: "permissions", label: "Phone permissions" },
  { id: "not-collected", label: "What the app does not collect" },
  { id: "processors", label: "Who processes it" },
  { id: "security", label: "How it is protected" },
  { id: "deletion", label: "Deleting your data" },
];

export default function DataSafetyPage() {
  return (
    <article className="flex flex-col gap-8">
      <LegalHero
        eyebrow={`${ANDROID_APP.name} by ${ANDROID_APP.developer}`}
        title="Data Safety"
        lede={
          <>
            A short summary of the data the {ANDROID_APP.name} Android app handles and why. The full
            detail is in the <TextLink href="/privacy-policy">Privacy Policy</TextLink>.
          </>
        }
      />

      <ReviewPanel page="data-safety" />

      <FactGrid
        facts={[
          { title: "Encrypted in transit", body: "The app talks to FlowHRMS and its file storage over encrypted connections." },
          { title: "No selling, no ads", body: "Data is not sold or used for advertising. The app contains no advertising or analytics SDKs." },
          { title: "No biometrics", body: "No fingerprint, face or other biometric data is collected." },
          { title: "You can ask for deletion", body: <>See <TextLink href="/delete-account">Account Deletion</TextLink>.</> },
        ]}
      />

      <OnThisPage items={SECTIONS} />

      <LegalSection id="about" title="About this page">
        <p>
          This page explains our data practices in plain language. It is separate from the
          &ldquo;Data safety&rdquo; section on the {ANDROID_APP.name} Google Play listing, which{" "}
          {CONTROLLER.name} completes in Google Play Console. If the two ever differ, the{" "}
          <TextLink href="/privacy-policy">Privacy Policy</TextLink> describes what we actually do.
        </p>
        <p>What the app handles depends on the features your company switches on.</p>
      </LegalSection>

      <LegalSection id="data" title="Data the app handles">
        <DataTable
          caption="Data the FlowHRMS app sends to FlowHRMS, and why"
          head={["Data", "Examples", "Why", "Required?"]}
          minWidth={700}
          rows={[
            ["Personal info", "Name, email address, mobile number; employee code, designation and department; company name and address (owners)", "Account, sign-in, employment record", "Yes"],
            ["Precise location", "Latitude, longitude and accuracy at the moment you check in or out", "Record attendance and confirm the place of work", "Yes, to check in from the Attendance screen"],
            ["Precise location — route", "Your position every few seconds from check-in to check-out, with battery level, only where your company switches route tracking on for you and you agree", "Show your working day's route and distance to you and your manager", "Optional"],
            ["Fitness info — physical activity", "Steps the phone counts, which way it faces, and whether you are still, walking, cycling or in a vehicle — during route tracking only, if you allow it", "Follow your route where GPS can't reach, and tell walking from driving", "Optional"],
            ["Photos", "Profile photo; photos you attach as proof of a task", "Profile, ID card, proof of work", "Optional"],
            ["Files and documents", "Documents you upload, such as ID or address proof; receipts", "Employment records your company needs; expenses", "Optional"],
            ["Pay information", "Salary details and payslips your employer prepares", "To show you your pay", "Set by your employer"],
            ["Health info", "Blood group, only if you give it", "ID card and emergencies", "Optional"],
            ["Work records", "Attendance times, leave requests and reasons, tasks and comments", "The HR features you use", "As your company requires"],
            ["Security data", "IP address and device or browser details when you consent or sign up", "Security, and proof of consent", "Yes"],
          ]}
        />
        <p>
          None of this is used for advertising, and none is sold. Within your company, people see
          records according to the roles your company sets.
        </p>
      </LegalSection>

      <LegalSection id="permissions" title="Phone permissions">
        <DataTable
          caption="Android permissions the FlowHRMS app uses"
          head={["Permission", "When it is used"]}
          minWidth={480}
          rows={[
            ["Location — while using the app", "When you check in or out, and on the Attendance screen to show your position first."],
            ["Location — all the time", "Only for route tracking, where your company switches it on for you and you agree: from check-in to check-out, with a notification showing the whole time."],
            ["Physical activity", "Only during route tracking, if you allow it: steps and whether you are walking or in a vehicle. Refusing it changes nothing else."],
            ["Camera", "Only when you choose to take a photo, for example as proof of a task."],
            ["Photos and files", "Only the items you pick with Android's picker, to upload them."],
          ]}
        />
        <p>You can turn any of these off in your phone&rsquo;s settings; the feature that needs it then stops working.</p>
      </LegalSection>

      <LegalSection id="not-collected" title="What the app does not collect">
        <List>
          <li>Biometric data — no fingerprint, face or voice recognition.</li>
          <li>Location before check-in or after check-out, or in the background at all unless route tracking applies to you.</li>
          <li>Contacts, call logs, SMS, or your photo gallery beyond the items you pick.</li>
          <li>Advertising IDs, browsing history or usage analytics.</li>
          <li>Bank account numbers — FlowHRMS has no fields for them.</li>
        </List>
      </LegalSection>

      <LegalSection id="processors" title="Who processes it">
        <p>
          Data is not shared with third parties for their own use. These service providers process it
          for {CONTROLLER.name}, on our instructions:
        </p>
        <List>
          {SERVICE_PROVIDERS.map((p) => (
            <li key={p.name}>
              <strong className="text-text-primary">{p.name}</strong> — {p.role.charAt(0).toLowerCase() + p.role.slice(1)}.
            </li>
          ))}
        </List>
        <p>
          Details are in <TextLink href="/privacy-policy#sharing">section 12 of the Privacy Policy</TextLink>.
          We disclose data to authorities only where the law requires it.
        </p>
      </LegalSection>

      <LegalSection id="security" title="How it is protected">
        <List>
          <li>Encrypted connections between the app, FlowHRMS and its file storage; the website accepts only HTTPS.</li>
          <li>Each company&rsquo;s data kept separate from every other company&rsquo;s.</li>
          <li>Your password is handled by our sign-in provider and never stored by FlowHRMS.</li>
          <li>On your phone, your sign-in session is kept in Android&rsquo;s encrypted secure storage.</li>
          <li>Uploaded files are private and open through short-lived links.</li>
          <li>Support access by {CONTROLLER.name} staff is recorded.</li>
        </List>
      </LegalSection>

      <LegalSection id="deletion" title="Deleting your data">
        <p>
          You can ask for your account and data to be deleted on the website after signing in, or by
          email to <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink>. We
          answer within {DATA_REQUEST_DAYS} days. Our team carries out the deletion and confirms it to
          you. Some records — for example wage and attendance records your employer must keep by law —
          are kept for as long as the law requires.
        </p>
        <Callout title="What is kept, and why">
          <p>
            The <TextLink href="/delete-account">Account Deletion</TextLink> page lists exactly what is
            deleted and what is kept.
          </p>
        </Callout>
        <div>
          <ButtonLink href="/delete-account">How to request deletion</ButtonLink>
        </div>
      </LegalSection>

      <RelatedPages current="/data-safety" />
    </article>
  );
}
