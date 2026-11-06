import type { Metadata } from "next";
import {
  Callout,
  DataTable,
  FactGrid,
  LegalHero,
  LegalSection,
  List,
  OnThisPage,
  RelatedPages,
  ReviewPanel,
  SubHeading,
  TextLink,
} from "@/components/legal/LegalPage";
import { CONTROLLER } from "@/lib/consent/documents";
import { DATA_REQUEST_DAYS } from "@/lib/consent/requests";
import {
  ANDROID_APP,
  POSTAL_ADDRESS,
  SERVICE_PROVIDERS,
  SITE,
} from "@/lib/legal/play-pages";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "How Flowacord handles personal data in FlowHRMS — the website and the Android app: what is collected, why, who processes it, how long it is kept and how to delete it.",
  alternates: { canonical: `${SITE}/privacy-policy` },
};

const SECTIONS = [
  { id: "who-we-are", label: "Who we are" },
  { id: "scope", label: "What this policy covers" },
  { id: "information", label: "Information we handle" },
  { id: "sources", label: "Where it comes from" },
  { id: "purposes", label: "Why we use it" },
  { id: "accounts", label: "Accounts and sign-in" },
  { id: "pay", label: "Pay, payslips and bank details" },
  { id: "attendance", label: "Attendance — no biometrics" },
  { id: "location", label: "Location" },
  { id: "files", label: "Photos, documents and uploads" },
  { id: "work", label: "Tasks, leave and other work records" },
  { id: "sharing", label: "Who can see it and who processes it" },
  { id: "security", label: "Security" },
  { id: "retention", label: "Retention, deletion and backups" },
  { id: "rights", label: "Your rights and choices" },
  { id: "children", label: "Children" },
  { id: "transfers", label: "Processing outside India" },
  { id: "changes", label: "Changes to this policy" },
  { id: "contact", label: "Contact and grievances" },
];

export default function PrivacyPolicyPage() {
  return (
    <article className="flex flex-col gap-8">
      <LegalHero
        page="/privacy-policy"
        eyebrow={`${CONTROLLER.product} by ${CONTROLLER.name}`}
        title="Privacy Policy"
        lede={
          <>
            How {CONTROLLER.name} handles personal data in {CONTROLLER.product} — the website at
            hrms.flowacord.com and the {ANDROID_APP.name} Android app. It explains, in more detail,
            the <TextLink href="/privacy">Privacy Policy and notices</TextLink> people accept when
            they sign up or activate an account.
          </>
        }
      />

      <ReviewPanel page="privacy-policy" />

      <FactGrid
        facts={[
          { title: "No biometrics", body: "FlowHRMS does not collect fingerprints, face scans or any other biometric data." },
          { title: "Location on your terms", body: "Location is saved when you check in or out. A route is recorded only if your company switches it on for you and you agree — and only from check-in to check-out." },
          { title: "No ads, no selling", body: "We do not sell personal data or use it for advertising. The app has no advertising or analytics SDKs." },
          { title: "Your employer decides", body: "For work records, your employer controls the data; Flowacord runs the system for them." },
        ]}
      />

      <OnThisPage items={SECTIONS} />

      <LegalSection id="who-we-are" title="1. Who we are">
        <p>
          {CONTROLLER.product} is provided by {CONTROLLER.name} (&ldquo;we&rdquo;, &ldquo;us&rdquo;).
          It is an attendance, leave, task and payroll-input system that businesses use for their
          staff.
        </p>
        <p>We have two roles, under the Digital Personal Data Protection Act, 2023:</p>
        <List>
          <li>
            <strong className="text-text-primary">For your own account</strong> — when you register a
            company or hold a FlowHRMS account in your own right, {CONTROLLER.name} is the Data
            Fiduciary: we decide how your account details are used.
          </li>
          <li>
            <strong className="text-text-primary">For employees&rsquo; work records</strong> — the
            company that employs you is the Data Fiduciary. {CONTROLLER.name} is its Data Processor
            and handles those records only on the company&rsquo;s instructions.
          </li>
        </List>
        <p>
          Contact: <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink>,{" "}
          <TextLink href={`tel:${CONTROLLER.phone.replace(/\s/g, "")}`}>{CONTROLLER.phone}</TextLink>.
          More in <TextLink href="#contact">section 19</TextLink>.
        </p>
      </LegalSection>

      <LegalSection id="scope" title="2. What this policy covers">
        <List>
          <li>The FlowHRMS website and web app at {SITE.replace("https://", "")}.</li>
          <li>
            The {ANDROID_APP.name} Android app ({ANDROID_APP.packageName}), published on Google Play by{" "}
            {ANDROID_APP.developer}.
          </li>
          <li>Emails and support we provide about FlowHRMS.</li>
        </List>
        <p>
          It does not cover how your employer uses FlowHRMS records in its own HR processes; ask your
          employer about that.
        </p>
      </LegalSection>

      <LegalSection id="information" title="3. Information we handle">
        <p>What is recorded depends on the features your company switches on.</p>
        <DataTable
          caption="Personal data handled by FlowHRMS"
          head={["Category", "What it includes", "Why"]}
          minWidth={640}
          rows={[
            ["Account and contact", "Name, email address, mobile number, your role in the company", "To create your account, sign you in and contact you"],
            ["Company registration", "Company name, staff count, industry, address; billing name, GSTIN and address if you buy a plan; how you heard about us (optional)", "To set up and bill the company account"],
            ["Employment record", "Employee code, designation, department, manager, branch, shift, joining date, employment type; your photo, and blood group if you give it", "To keep your employment record, route requests, and print your ID card"],
            ["Attendance", "Check-in and check-out times; location at that moment (latitude, longitude, accuracy) and distance from your workplace; whether the phone reported a simulated location; notes and reasons you add", "To record attendance and confirm a permitted place of work"],
            ["Field visits (if used)", "Location when you tap Going out, Reached, End visit or Back at office; places, purpose, notes and photos; road distance", "To record work trips and pay travel allowance"],
            ["Leave", "Dates, type and the reason you give; the decision and its reason", "So your manager can decide on leave"],
            ["Tasks and proof of work", "Tasks, notes, and photos or files you attach", "To show work was done"],
            ["Documents", "Files you or HR upload — for example ID or address proof", "To keep the employment records your company needs"],
            ["Pay and expenses", "Salary structure, payroll lines, adjustments, payslips; expense claims and receipts", "To prepare pay and settle expenses"],
            ["Notifications (mobile app)", "A notification token for each phone you sign in on, the kind of phone (Android or iOS), when it was last used; the title and text of each notification sent to you", "To send you notifications — for example a leave decision or a new task. A phone's token is deleted when you sign out on it, and all of them when your account is closed"],
            ["Security and proof of consent", "IP address, browser or device details and time when you consent, sign up or verify; an activity log of actions in your company account", "For security, fraud prevention, and to prove what was agreed"],
            ["Demo requests", "Name, company, phone and notes sent from the website demo form", "To reply to you"],
          ]}
        />
        <p>
          <strong className="text-text-primary">What we do not collect:</strong> biometric data,
          contacts, call logs, SMS, browsing history, or advertising identifiers. FlowHRMS has no
          fields for Aadhaar, PAN or bank account numbers (see <TextLink href="#pay">section 7</TextLink>{" "}
          for documents that may contain them).
        </p>
      </LegalSection>

      <LegalSection id="sources" title="4. Where the information comes from">
        <List>
          <li><strong className="text-text-primary">You</strong> — what you type, and the photos and files you choose to upload.</li>
          <li><strong className="text-text-primary">Your employer</strong> — admins and HR add employees and their employment and pay details.</li>
          <li><strong className="text-text-primary">Your device</strong> — location when you check in or out, and the camera when you take a photo, only with your permission.</li>
          <li><strong className="text-text-primary">Automatically</strong> — IP address and browser or device details when you consent, sign up or verify an address.</li>
        </List>
      </LegalSection>

      <LegalSection id="purposes" title="5. Why we use it, and on what basis">
        <p>
          We use personal data to provide, secure and support FlowHRMS and to meet legal obligations.
          We rely on the consent you give through our notices, and on the legitimate uses the
          Digital Personal Data Protection Act, 2023 permits — including employment purposes where
          your employer relies on them. Optional uses, such as product updates, are asked for
          separately and can be refused.
        </p>
        <p>
          Named {CONTROLLER.name} staff may open a customer company&rsquo;s account to support it and
          to maintain and improve FlowHRMS. Each access is recorded, and any change is shown to the
          company as &ldquo;Flowacord support&rdquo;.
        </p>
      </LegalSection>

      <LegalSection id="accounts" title="6. Accounts and sign-in">
        <List>
          <li>A company owner can register a company on the website or in the Android app. Employees are added or invited by their company&rsquo;s admin.</li>
          <li>You sign in with your email address and password. Sign-in is handled by our database and sign-in provider; FlowHRMS never stores your password.</li>
          <li>On your phone, the app keeps your sign-in session, your basic profile and (if you ask it to) your email address in the device&rsquo;s encrypted secure storage. Signing out removes them.</li>
        </List>
      </LegalSection>

      <LegalSection id="pay" title="7. Pay, payslips and bank details">
        <p>
          FlowHRMS records salary structures, payroll lines, adjustments and payslips that your
          employer prepares. You can see your own payslips; within your company, only people whose
          role includes payroll access can see others&rsquo; pay.
        </p>
        <p>
          FlowHRMS does not have fields for bank account numbers and does not make payments to
          employees. If your employer asks you to upload a document such as a cancelled cheque or a
          bank statement, that document is stored like any other upload
          (<TextLink href="#files">section 10</TextLink>).
        </p>
        <p>
          Company owners who buy a plan pay through Razorpay. Card and bank details are entered with
          Razorpay; FlowHRMS receives only the payment reference and outcome.
        </p>
      </LegalSection>

      <LegalSection id="attendance" title="8. Attendance — no biometric verification">
        <Callout title="FlowHRMS does not use biometrics">
          <p>
            Attendance is recorded when you tap Check in or Check out, together with your location at
            that moment. FlowHRMS does not use fingerprint, face, iris or voice recognition, and does
            not collect or store biometric data.
          </p>
          <p>
            If you unlock your phone with a fingerprint or your face, that is done by Android. The
            FlowHRMS app does not use it and receives nothing from it.
          </p>
        </Callout>
        <p>
          Your company may set a workplace area. A check-in outside it, or too close to its edge to
          be sure, is flagged for your manager to review. A check-in with a location the phone
          reports as simulated is refused.
        </p>
      </LegalSection>

      <LegalSection id="location" title="9. Location">
        <List>
          <li>The Android app asks for location <strong className="text-text-primary">while you are using it</strong>. It asks for location <strong className="text-text-primary">all the time</strong> only if your company has switched route tracking on for you, after showing you what is recorded and asking you to agree.</li>
          <li>When you open the Attendance screen, the app reads your location to show it before you check in. It is sent to FlowHRMS only when you tap Check in or Check out.</li>
          <li>When you check in or out with your location, FlowHRMS saves the latitude, longitude and accuracy at that moment, and the distance from your workplace. It does not track you between check-in and check-out unless route tracking applies to you (below).</li>
          <li>An admin who checks someone in or out from their own phone sends the admin&rsquo;s location with that entry. An admin setting up a workplace can use their current location to fill in its coordinates.</li>
          <li>Where a company uses field visits, location is also saved at each visit tap — and you can refuse it; visits are then recorded without location.</li>
          <li>
            <strong className="text-text-primary">Route tracking.</strong> Where your company switches it on for you and you agree, the app records
            your location every few seconds from check-in to check-out (about once a minute while you are still) — even
            when the app is closed — with your battery level and whether a fake-location app was used. If you also allow
            &ldquo;Physical activity&rdquo;, it records the steps your phone counts, which way it faces, and whether you are
            still, walking, cycling or in a vehicle, to follow your route where GPS can&rsquo;t reach; refusing it changes
            nothing else. Android shows a notification the whole time. It never records
            before check-in or after check-out, and stops the moment you check out. You see your own route exactly as your
            manager does. Your route is seen only by you, your reporting manager, the head of your department, your
            company&rsquo;s owner and admins, and anyone else your company allows to see everyone&rsquo;s field visits; it
            is never sold, shared for advertising or used for ads. Route points are deleted after 60 days; the
            day&rsquo;s summary stays with your attendance. You can stop sharing your route at any time in the app
            (My route, or Privacy &amp; consent) without affecting check-in. If you
            refuse, you still check in as usual and your manager sees that your route isn&rsquo;t shared. You can change your
            choice any time in Account → Privacy &amp; consent.
          </li>
        </List>
        <p>
          You can turn location off in your phone&rsquo;s settings at any time. The app&rsquo;s
          Attendance screen needs location to check you in or out, so while it is off, ask your admin
          or manager to record your attendance.
        </p>
      </LegalSection>

      <LegalSection id="files" title="10. Photos, documents and uploads">
        <List>
          <li>The app uses the camera only when you choose to take a photo — for example, proof that a task is done.</li>
          <li>Photos and files are chosen with Android&rsquo;s own picker; the app does not read your gallery.</li>
          <li>Uploads — profile photos, task proof, documents and receipts — are kept in private storage. They open through links that expire after a short time. Opening a document or proof file on the website is recorded in the activity log.</li>
          <li>Within your company, documents are visible to you and to people whose role includes document access.</li>
        </List>
      </LegalSection>

      <LegalSection id="work" title="11. Tasks, leave and other work records">
        <p>
          Tasks, comments, proof of work, leave requests and approvals are visible to the people
          involved and to those with the right role in your company. Please do not put more personal
          detail — for example about your health — in a leave reason than your employer needs.
        </p>
      </LegalSection>

      <LegalSection id="sharing" title="12. Who can see it and who processes it">
        <SubHeading>Within your company</SubHeading>
        <p>
          Your company&rsquo;s admins, HR and managers see records according to the roles your company
          sets. Each company&rsquo;s data is kept separate from every other company&rsquo;s.
        </p>
        <SubHeading>Service providers</SubHeading>
        <p>
          These providers process data for us, under their terms. Most act only on our instructions.
          Expo and Google Maps Platform may also use what they receive for their own purposes, such as
          running and improving their services, under their own privacy policies; we pass them only
          what they need (a phone&rsquo;s notification token and the notification&rsquo;s text; the start
          and end points of a field-visit leg).
        </p>
        <DataTable
          caption="Service providers that process data for FlowHRMS"
          head={["Provider", "What for", "Data involved", "Privacy policy"]}
          minWidth={720}
          rows={SERVICE_PROVIDERS.map((p) => [
            p.name,
            p.role,
            p.data,
            p.link ? <TextLink href={p.link}>{p.name}</TextLink> : "—",
          ])}
        />
        <SubHeading>Legal disclosures</SubHeading>
        <p>We disclose data to authorities only where the law requires it.</p>
        <p>We do not sell personal data or share it for advertising.</p>
      </LegalSection>

      <LegalSection id="security" title="13. Security">
        <List>
          <li>Connections to FlowHRMS are encrypted in transit: the website accepts only HTTPS, and plain HTTP is redirected to it.</li>
          <li>Each company&rsquo;s data is kept separate, and staff access follows least privilege.</li>
          <li>Passwords are handled by our sign-in provider and never stored by FlowHRMS. Invitation links and verification codes are stored only in a scrambled (hashed) form.</li>
          <li>Uploaded files are private and open through short-lived links.</li>
          <li>Security-relevant actions, document views and support access are logged.</li>
          <li>Backups are encrypted before they are stored.</li>
        </List>
        <p>
          No system is completely secure. If a personal data breach affects you, we will tell you and
          the Data Protection Board of India as the law requires.
        </p>
      </LegalSection>

      <LegalSection id="retention" title="14. Retention, deletion and backups">
        <List>
          <li><strong className="text-text-primary">Your own account</strong> is kept while it is open. When we close it at your request, nobody can sign in to it again, it is unlinked from every company at once, and your phones get no more notifications. What remains is kept for up to three months and erased or anonymised within 90 days of closing, except what the law requires us or your employer to keep.</li>
          <li><strong className="text-text-primary">A company account</strong> that is closed can export its data for 30 days; after that we delete it, except what the law requires us to keep, such as tax invoices.</li>
          <li><strong className="text-text-primary">Employees&rsquo; work records</strong> are kept by your employer for as long as it needs them and as the law requires (for example wage and attendance records). Ask your employer about its retention.</li>
          <li><strong className="text-text-primary">Proof of consent</strong> and of requests you make is kept for as long as we may need to show it. <strong className="text-text-primary">Security logs</strong> are kept for at least one year.</li>
          <li><strong className="text-text-primary">Backups</strong> are encrypted. Data deleted from FlowHRMS can remain in a backup taken before the deletion until that backup is deleted; we do not restore it into use.</li>
        </List>
        <p>
          To ask for your account and data to be deleted, see{" "}
          <TextLink href="/delete-account">Account Deletion</TextLink>. Our team closes the account and
          confirms it to you by email; the rest is then erased automatically within 90 days.
        </p>
      </LegalSection>

      <LegalSection id="rights" title="15. Your rights and choices">
        <p>Under the Digital Personal Data Protection Act, 2023 you may:</p>
        <List>
          <li>ask for a summary of the personal data we hold about you and how it is used;</li>
          <li>ask us to correct, complete or update it;</li>
          <li>ask us to erase it, where it is no longer needed and the law does not require us to keep it;</li>
          <li>withdraw your consent at any time, as easily as you gave it;</li>
          <li>nominate another person to exercise these rights if you die or become unable to;</li>
          <li>raise a grievance with us.</li>
        </List>
        <p>
          Signed in on the website, go to <strong className="text-text-primary">Account → Privacy &amp; consent</strong> to
          make a request or withdraw consent, or write to us. We respond within {DATA_REQUEST_DAYS} days.
          For work records, ask your employer&rsquo;s admin or HR first; we will pass your request to
          them.
        </p>
        <p>You can also turn off location or camera access in your phone&rsquo;s settings at any time.</p>
      </LegalSection>

      <LegalSection id="children" title="16. Children">
        <p>
          FlowHRMS is not intended for anyone under 18. Companies must not add a person under 18
          without verifiable consent of a parent or lawful guardian.
        </p>
      </LegalSection>

      <LegalSection id="transfers" title="17. Processing outside India">
        <p>
          The FlowHRMS database, sign-in and website file storage run in Supabase&rsquo;s Mumbai
          (India) region. Some of our other service providers may process data outside India, where
          the law permits.
        </p>
      </LegalSection>

      <LegalSection id="changes" title="18. Changes to this policy">
        <p>
          When our practices change we update this page. If a change affects what you consented to, we
          publish a new version of the notice and ask for your consent again before it applies.
        </p>
      </LegalSection>

      <LegalSection id="contact" title="19. Contact and grievances">
        <div className="rounded-surface-card border border-border-default bg-surface-default p-5">
          <p className="font-heading text-body font-semibold text-text-primary">
            {CONTROLLER.grievanceOfficer}
          </p>
          <p className="mt-1">
            Email: <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink>
            <br />
            Phone: <TextLink href={`tel:${CONTROLLER.phone.replace(/\s/g, "")}`}>{CONTROLLER.phone}</TextLink>
            <br />
            Website: <TextLink href={SITE}>{SITE.replace("https://", "")}</TextLink>
            {POSTAL_ADDRESS && (
              <>
                <br />
                Post: {POSTAL_ADDRESS}
              </>
            )}
          </p>
        </div>
        <p>
          If you are not satisfied with our answer, you may complain to the Data Protection Board of
          India through the online process it provides; current details are published by the Ministry
          of Electronics and Information Technology at{" "}
          <TextLink href="https://www.meity.gov.in">meity.gov.in</TextLink>.
        </p>
      </LegalSection>

      <RelatedPages current="/privacy-policy" />
    </article>
  );
}
