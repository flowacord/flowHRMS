import type { Metadata } from "next";
import {
  ButtonLink,
  Callout,
  DataTable,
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
import { ACCOUNT_RETENTION_DAYS } from "@/lib/privacy/retention";
import { ANDROID_APP, SITE } from "@/lib/legal/play-pages";

export const metadata: Metadata = {
  title: "Delete your account",
  description:
    "How to ask Flowacord to delete your FlowHRMS account and data — on the website or by email — what is deleted, what is kept and why, and how long it takes.",
  alternates: { canonical: `${SITE}/delete-account` },
};

/**
 * Pre-filled email. Asks only for what identifies the account; never a
 * password, ID number or bank detail.
 */
const MAIL_SUBJECT = "Account deletion request";
const MAIL_BODY = [
  "Please delete my FlowHRMS account.",
  "",
  "Name:",
  "Email address on the account:",
  "Company name:",
  "",
  "(Send this from the email address on your FlowHRMS account. Do not include your password.)",
].join("\n");
const MAILTO = `mailto:${CONTROLLER.email}?subject=${encodeURIComponent(MAIL_SUBJECT)}&body=${encodeURIComponent(MAIL_BODY)}`;

const SECTIONS = [
  { id: "who", label: "Who can ask" },
  { id: "website", label: "Option 1: in the app or on the website" },
  { id: "email", label: "Option 2: by email" },
  { id: "verify", label: "How we check it is you" },
  { id: "process", label: "How the deletion is done" },
  { id: "deleted", label: "What is deleted and what is kept" },
  { id: "timeline", label: "How long it takes" },
  { id: "track", label: "Following your request" },
  { id: "not-deletion", label: "What does not delete an account" },
  { id: "help", label: "If your request is delayed" },
];

export default function DeleteAccountPage() {
  return (
    <article className="flex flex-col gap-8">
      <LegalHero
        page="/delete-account"
        eyebrow={`${ANDROID_APP.name} by ${ANDROID_APP.developer}`}
        title="Delete your FlowHRMS account"
        lede={
          <>
            You can ask {CONTROLLER.name} to delete your {CONTROLLER.product} account and the data
            linked to it. This covers the {ANDROID_APP.name} Android app and the website — it is the
            same account. You do not need the app installed to ask.
          </>
        }
      />

      <ReviewPanel page="delete-account" />

      <div className="flex flex-col gap-3 rounded-surface-card border border-border-default bg-surface-default p-5 shadow-elevation-1">
        <p className="font-heading text-h3 text-text-primary">Request deletion</p>
        <p className="text-secondary text-text-secondary">
          Sign in on the website with the same email and password you use in the app, or email us.
          Both reach the {CONTROLLER.name} team, and every request is answered within{" "}
          {DATA_REQUEST_DAYS} days.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <ButtonLink href="/sign-in?next=/account/privacy">Sign in and request deletion</ButtonLink>
          <ButtonLink href={MAILTO} variant="outline">
            Email a deletion request
          </ButtonLink>
        </div>
        <p className="text-caption text-text-tertiary">
          The email button opens your mail app with a ready-made message to {CONTROLLER.email}.
        </p>
      </div>

      <OnThisPage items={SECTIONS} />

      <LegalSection id="who" title="1. Who can ask">
        <p>Anyone with a FlowHRMS account can ask for it to be deleted:</p>
        <List>
          <li><strong className="text-text-primary">Employees</strong>, whose account was created by their company.</li>
          <li><strong className="text-text-primary">Company owners and admins</strong>, including people who registered a company in the app or on the website.</li>
        </List>
        <p>
          You can ask only for your own account. If you are the only owner of a company, we will ask
          you first whether someone else should become the owner or the company account should be
          closed.
        </p>
      </LegalSection>

      <LegalSection id="website" title="2. Option 1: in the app or on the website">
        <p>
          <strong className="text-text-primary">In the {ANDROID_APP.name} app:</strong> open{" "}
          <strong className="text-text-primary">Menu → Delete Account</strong> (also under Account and
          Help), then tap <strong className="text-text-primary">Request account deletion</strong> and
          confirm. The same screen shows your request&rsquo;s progress and our answer.
        </p>
        <p>
          <strong className="text-text-primary">On the website:</strong>
        </p>
        <List ordered>
          <li>Go to <TextLink href="/sign-in">{SITE.replace("https://", "")}/sign-in</TextLink> and sign in with the email and password you use in the app.</li>
          <li>Open <strong className="text-text-primary">Account → Privacy &amp; consent</strong>.</li>
          <li>Under <strong className="text-text-primary">Ask about your data</strong>, choose <strong className="text-text-primary">Delete my account</strong> and tap <strong className="text-text-primary">Send request</strong>. Details are optional.</li>
        </List>
        <p>
          <strong className="text-text-primary">Withdraw my consent</strong> on the same page also asks
          us to close your account and erase your data, and signs you out straight away.
        </p>
      </LegalSection>

      <LegalSection id="email" title="3. Option 2: by email">
        <p>
          If you cannot sign in, email <TextLink href={MAILTO}>{CONTROLLER.email}</TextLink> with the
          subject &ldquo;{MAIL_SUBJECT}&rdquo;. Include:
        </p>
        <List>
          <li>your name;</li>
          <li>the email address on your FlowHRMS account — ideally send from that address;</li>
          <li>the name of your company.</li>
        </List>
        <Callout title="Never send your password">
          <p>
            We will never ask for it. Do not send ID numbers, bank details or documents either — we do
            not need them to find your account.
          </p>
        </Callout>
      </LegalSection>

      <LegalSection id="verify" title="4. How we check it is you">
        <List>
          <li>A request made in the app, or after signing in on the website, is already linked to your account.</li>
          <li>For an email request, we write to the email address on the account and act once it is confirmed from there.</li>
          <li>If you are an employee, we tell your company, because it is responsible for your work records.</li>
        </List>
      </LegalSection>

      <LegalSection id="process" title="5. How the deletion is done">
        <p>
          Sending a request does not delete anything straight away: our team checks it first. Then
          the deletion happens in two steps.
        </p>
        <List ordered>
          <li>
            <strong className="text-text-primary">We close your account.</strong> From that moment nobody
            can sign in to it again, on the app or the website. It is unlinked from your company, route
            tracking stops, and your phone gets no more notifications. We confirm this to you by email,
            and it is shown as the answer to your request.
          </li>
          <li>
            <strong className="text-text-primary">The rest is erased automatically.</strong> What is
            linked to the account is kept, unlinked, for up to three months — so a mistaken or disputed
            request can be looked into — and then erased or anonymised, always within{" "}
            {ACCOUNT_RETENTION_DAYS} days of closing, as the table below sets out.
          </li>
        </List>
      </LegalSection>

      <LegalSection id="deleted" title="6. What is deleted and what is kept">
        <DataTable
          caption="What happens to each kind of data after a deletion request"
          head={["Data", "What happens", "Why"]}
          minWidth={620}
          rows={[
            ["Your sign-in account and access", "Blocked for good when your account is closed; deleted within 90 days", "—"],
            ["Notifications to your phone", "Stop when your account is closed; the phone's notification token is deleted then", "—"],
            ["Your profile — name, email, mobile number, photo, blood group", "Erased within 90 days of closing; your past actions then show as “Deleted user”", "—"],
            ["Your route tracking — route points and day summaries", "Deleted within 90 days of closing", "—"],
            ["An employee's work records — attendance, leave, tasks, payslips, pay, documents and field visits", "Kept by your employer, under “Deleted user”, for as long as the law requires", "Employers must keep wage and attendance records by law"],
            ["A company account (owner's request)", "Closed. The company can export its data for 30 days; then it is deleted", "So the company keeps what it needs"],
            ["Tax invoices and payment records for a plan", "Kept", "Tax law requires them"],
            ["Record of your consent and of this request", "Kept, including the email address they were made from", "To show what was agreed and that we acted on your request"],
            ["Security logs", "Kept for at least one year", "Security and fraud prevention"],
            ["Encrypted backups", "Copies taken before the deletion remain until those backups are deleted; they are not restored into use", "Backups protect everyone's data against loss"],
          ]}
        />
        <p>
          Everything in the table that is erased is erased within {ACCOUNT_RETENTION_DAYS} days of your
          account being closed. See{" "}
          <TextLink href="/privacy-policy#retention">Retention, deletion and backups</TextLink> in the
          Privacy Policy.
        </p>
      </LegalSection>

      <LegalSection id="timeline" title="7. How long it takes">
        <p>
          We answer every request within {DATA_REQUEST_DAYS} days of receiving it, and tell you what was
          deleted and anything that had to be kept, with the reason. Once your account is closed, the
          rest is erased within {ACCOUNT_RETENTION_DAYS} days.
        </p>
      </LegalSection>

      <LegalSection id="track" title="8. Following your request">
        <List>
          <li>On the website, it appears under <strong className="text-text-primary">Your requests</strong> on the Privacy &amp; consent page — Received, In progress, Answered or Declined.</li>
          <li>Email requests are answered by email.</li>
        </List>
      </LegalSection>

      <LegalSection id="not-deletion" title="9. What does not delete an account">
        <List>
          <li>Uninstalling the app or signing out — your account stays.</li>
          <li>Your company marking you as having left — your access ends, but your account and records stay until deletion is requested and completed.</li>
        </List>
      </LegalSection>

      <LegalSection id="help" title="10. If your request is delayed">
        <p>
          Write to the {CONTROLLER.grievanceOfficer} at{" "}
          <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink> or call{" "}
          <TextLink href={`tel:${CONTROLLER.phone.replace(/\s/g, "")}`}>{CONTROLLER.phone}</TextLink>.
          If you are not satisfied with our answer, you may complain to the Data Protection Board of
          India; details are published at{" "}
          <TextLink href="https://www.meity.gov.in">meity.gov.in</TextLink>.
        </p>
      </LegalSection>

      <RelatedPages current="/delete-account" />
    </article>
  );
}
