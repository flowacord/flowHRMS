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
  { id: "monitoring", label: "Route tracking and monitoring" },
  { id: "data", label: "Data the app handles" },
  { id: "permissions", label: "Phone permissions" },
  { id: "not-collected", label: "What the app does not collect" },
  { id: "processors", label: "Who receives it" },
  { id: "security", label: "How it is protected" },
  { id: "deletion", label: "Deleting your data" },
];

/** Providers that handle data from the app (website-only ones are on the Privacy Policy). */
const APP_PROVIDERS = SERVICE_PROVIDERS.filter((p) => !p.websiteOnly);
/** Act only on our instructions: not "shared" in Google Play's terms. */
const PROCESSORS = APP_PROVIDERS.filter((p) => !p.ownPurposes);
/** May also use the data for their own purposes: "shared" on Google Play (docs/md/PLAY-DATA-SAFETY.md §5). */
const SHARED_WITH = APP_PROVIDERS.filter((p) => p.ownPurposes);

/** What each of SHARED_WITH receives from the app, in the app's terms (the provider's `data` is website-wide). */
const SHARED_DETAIL: Record<string, string> = {
  Expo: "delivers push notifications to the app. It receives this phone's push token and installation identifier, and the title and text of each notification, which can include a colleague's name, leave dates or the reason given for a decision",
  "Google Maps Platform":
    "draws the maps on the app's route screens and works out road distance for field visits. To show a map, Google receives the area shown, your phone's IP address and basic device details, an identifier for the map software, how you move and zoom the map, and crash reports from it, and uses them to run and improve its services. For road distance, FlowHRMS's server sends Google the start and end point of each field-visit leg",
};

export default function DataSafetyPage() {
  return (
    <article className="flex flex-col gap-8">
      <LegalHero
        page="/data-safety"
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
          { title: "Encrypted in transit", body: "Everything the app sends goes over encrypted (HTTPS) connections." },
          { title: "No selling, no ads", body: "Data is not sold or used for advertising. The app contains no advertising or analytics SDKs." },
          { title: "No biometrics", body: "No fingerprint, face or other biometric data is collected." },
          { title: "You can ask for deletion", body: <>In the app, or see <TextLink href="/delete-account">Account Deletion</TextLink>.</> },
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

      <LegalSection id="monitoring" title="Route tracking and monitoring">
        <p>
          {ANDROID_APP.name} is an employee management app that your employer provides. Where your
          company switches route tracking on for you and you agree in the app, it is also an employee
          monitoring tool: it records your location from check-in to check-out, including while the
          app is closed, so you and your manager can see the day&rsquo;s route.
        </p>
        <List>
          <li>It never records before check-in, after check-out or on days off.</li>
          <li>A notification shows on your phone the whole time it records.</li>
          <li>
            You can stop it at any time in the app: My route or Privacy &amp; consent &rarr; Stop
            sharing my route. Saying no never stops you checking in.
          </li>
        </List>
        <p>
          Because of this feature, {ANDROID_APP.name} is declared to Google Play as an employee
          monitoring app, and Google Play Protect may tell you that a monitoring app is installed on
          your phone.
        </p>
      </LegalSection>

      <LegalSection id="data" title="Data the app handles">
        <DataTable
          caption="Data the FlowHRMS app sends from your phone, and why"
          head={["Data", "Examples", "Why", "Required?"]}
          minWidth={700}
          rows={[
            ["Personal info", "Your name, email address and mobile number; your FlowHRMS account ID, sent with each request; for people a manager adds from the app, their name, email, mobile, department and designation; company name, address and GSTIN (owners and admins); the details on an ID document you choose to upload, such as an ID number, date of birth or address", "Account, sign-in, employment record", "Yes"],
            ["Precise location", "Latitude, longitude and accuracy when you check in or out, and whether a fake-location app was in use; where your company uses field visits, the same when you tap Going out, Reached, End visit or Back at office, if you allow it; a branch's position, when an admin sets it from their phone", "Record attendance, confirm the place of work, and record work trips", "Yes, to check in from the app; optional at field-visit taps"],
            ["Approximate location", "If you let FlowHRMS use only your approximate location: the position your phone sends when you check in or out (FlowHRMS refuses it and doesn't keep it), and at field-visit taps if you allow location there (kept with the visit). Route tracking never records it", "As for precise location", "Optional — only if you choose approximate location"],
            ["Precise location — route", "Your position every few seconds (about once a minute while you are still) from check-in to check-out, only where your company switches route tracking on for you and you agree", "Show your working day's route and distance to you and your manager", "Optional"],
            ["Fitness info — physical activity", "Steps the phone counts, which way it faces, and whether you are still, walking, cycling or in a vehicle — during route tracking only, if you allow it", "Follow your route where GPS can't reach, and tell walking from driving", "Optional"],
            ["Health info", "That a leave request is for sick leave, and the reason you write for it", "Your leave record", "Optional — only if you ask for sick leave"],
            ["Photos", "Profile photo; photos you take or pick as proof of a task; the photo you take when you reach a place on a field visit", "Profile, ID card, proof of work, record of a visit", "Optional, unless your company asks for a photo at each visit"],
            ["Files and documents", "Documents you upload to your document vault, such as ID, address or bank proof", "Employment records your company needs", "Optional"],
            ["Financial info", "The bank details on a bank proof (a cheque or bank statement) if you choose to upload one to your document vault. FlowHRMS has no fields for bank account or card numbers, and the app takes no payments", "Employment records your company needs, such as where your salary is paid", "Optional"],
            ["Work records and messages", "Check-in and check-out times; leave requests and their reasons; tasks, notes and comments; field-visit places, purposes and notes; approvals you give; the reason you give when you ask for your account to be deleted", "The HR features you use", "As your company requires"],
            ["Device or other IDs", "A push notification token for this phone, and the installation identifiers Firebase Cloud Messaging and Expo create to deliver notifications to it — only after you sign in, and only while notifications are allowed for FlowHRMS; when you open a route map, an identifier Google Maps creates for its map software; your IP address (see Security data)", "Send you notifications, and stop when you sign out; show maps; security", "Yes for the IP address; the notification token is optional"],
            ["App diagnostics", "During route tracking: battery level, and whether location, location permission or battery saver was switched off; whether a file upload worked, and why not; when you open a route map, Google Maps' own performance data and crash reports", "Explain gaps in a route; fix failed uploads; Google uses its own to run and improve Google Maps", "Yes, while you use those features"],
            ["Map use", "When you open a route map: how you move and zoom it, collected by Google Maps", "Google uses it to run and improve Google Maps", "Only when you open a route map"],
            ["Security data", "IP address and device details when you sign up or give consent; IP address in our hosting provider's request logs (on Google Play, under Device or other IDs)", "Security, and proof of consent", "Yes"],
          ]}
        />
        <p>
          None of this is used for advertising, and none is sold. Within your company, people see
          records according to the roles your company sets. FlowHRMS keeps these records for your
          employer, so your employer seeing them is the purpose of the app, not sharing with an
          outside company.
        </p>
        <p>
          The app also shows you records your employer keeps in FlowHRMS on the website — for
          example salary details and payslips, or a blood group on your ID card. The app displays
          them but does not send them, so they are not data the app collects; the{" "}
          <TextLink href="/privacy-policy">Privacy Policy</TextLink> covers them.
        </p>
      </LegalSection>

      <LegalSection id="permissions" title="Phone permissions">
        <DataTable
          caption="Android permissions the FlowHRMS app uses"
          head={["Permission", "When it is used"]}
          minWidth={480}
          rows={[
            ["Location — while using the app", "When you check in or out (and on the Attendance screen, to show your position first); at field-visit taps if your company uses field visits; when an admin sets a branch from their current position."],
            ["Location — all the time", "Only for route tracking, where your company switches it on for you and you agree: from check-in to check-out, with a notification showing the whole time."],
            ["Physical activity", "Only during route tracking, if you allow it: steps and whether you are walking or in a vehicle. Refusing it changes nothing else."],
            ["Camera", "Only when you choose to take a photo — proof of a task, or a photo at a field visit."],
            ["Photos and files", "Only the items you pick with Android's picker, to upload them."],
            ["Notifications", "Android asks once after you sign in. If you allow it, FlowHRMS can notify you, for example when a leave request is decided. Route tracking needs it, so you can always see when your route is recorded."],
          ]}
        />
        <p>You can turn any of these off in your phone&rsquo;s settings; the feature that needs it then stops working.</p>
      </LegalSection>

      <LegalSection id="not-collected" title="What the app does not collect">
        <List>
          <li>Biometric data — no fingerprint, face or voice recognition.</li>
          <li>Location in the background unless route tracking applies to you — and never a route before check-in or after check-out.</li>
          <li>Contacts, call logs, SMS, or your photo gallery beyond the items you pick.</li>
          <li>Advertising IDs or browsing history. FlowHRMS runs no usage analytics of its own; what Google Maps collects is described below.</li>
          <li>Bank account or card numbers in any field — FlowHRMS has none. A bank document you choose to upload is kept as a file.</li>
        </List>
      </LegalSection>

      <LegalSection id="processors" title="Who receives it">
        <p>
          We do not sell data or share it for advertising. These service providers process data
          from the app for {CONTROLLER.name}, on our instructions:
        </p>
        <List>
          {PROCESSORS.map((p) => (
            <li key={p.name}>
              <strong className="text-text-primary">{p.name}</strong> — {p.role.charAt(0).toLowerCase() + p.role.slice(1)}.
            </li>
          ))}
        </List>
        <p>
          These companies receive some data from the app to provide their service and may also use it
          for their own purposes, under their own privacy policies, so the Google Play listing shows
          it as shared:
        </p>
        <List>
          {SHARED_WITH.map((p) => (
            <li key={p.name}>
              <strong className="text-text-primary">{p.name}</strong> —{" "}
              {SHARED_DETAIL[p.name] ?? p.data.charAt(0).toLowerCase() + p.data.slice(1)} (
              <TextLink href={p.link}>privacy policy</TextLink>).
            </li>
          ))}
        </List>
        <p>
          When you choose to share a report or file from the app to another app, it goes where you
          send it. Details are in{" "}
          <TextLink href="/privacy-policy#sharing">section 12 of the Privacy Policy</TextLink>. We
          disclose data to authorities only where the law requires it.
        </p>
      </LegalSection>

      <LegalSection id="security" title="How it is protected">
        <List>
          <li>Encrypted (HTTPS) connections between the app, FlowHRMS and the services above; the website accepts only HTTPS.</li>
          <li>Each company&rsquo;s data kept separate from every other company&rsquo;s.</li>
          <li>Your password is handled by our sign-in provider and never stored by FlowHRMS.</li>
          <li>On your phone, your sign-in session is kept in Android&rsquo;s encrypted secure storage.</li>
          <li>Uploaded files are private and open through short-lived links.</li>
          <li>Support access by {CONTROLLER.name} staff is recorded.</li>
        </List>
      </LegalSection>

      <LegalSection id="deletion" title="Deleting your data">
        <p>
          You can ask for your account and data to be deleted in the app (Account → Delete account),
          on the website after signing in, or by email to{" "}
          <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink>. We answer
          within {DATA_REQUEST_DAYS} days. Our team carries out the deletion and confirms it to you.
          Some records — for example wage and attendance records your employer must keep by law — are
          kept for as long as the law requires.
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
