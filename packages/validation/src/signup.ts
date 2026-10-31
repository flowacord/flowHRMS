import { z } from "zod";
import { HEARD_FROM, INDUSTRIES, SIGNUP_ROLES, STATES_AND_UTS } from "./catalog";
import { email, indianMobile, newPassword, optionalIndianMobile, optionalText, pincode, requiredText } from "./primitives";

/**
 * Starting a free trial: the four steps of the website's /start form, and
 * the app's one-screen sign-up (POST /api/v1/auth/sign-up).
 *
 * The form checks each step before moving on, and the server checks
 * everything again — the client's checks are a courtesy, never the
 * enforcement.
 */

const companyName = requiredText("your company's name", 2, 120);

/** Step 1: the company. */
export const companyStep = z.object({
  companyName,
  // An empty box would coerce to 0 and read "At least 1" — say what is
  // actually missing instead.
  staffCount: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? undefined : v),
    z.coerce
      .number({ error: "Enter how many people work there." })
      .int("Use a whole number.")
      .min(1, "Enter how many people work there (at least 1).")
      .max(100_000, "That number looks too large."),
  ),
  industry: z.enum(INDUSTRIES, { error: "Choose your industry or trade." }),
});

/** Step 2: where it is. */
export const addressStep = z.object({
  pincode,
  state: z.enum(STATES_AND_UTS, { error: "Choose the state." }),
  city: requiredText("the city or town", 2, 80),
});

/** Step 3: the person signing up. `mobile` comes out as 10 digits. */
export const detailsStep = z.object({
  name: requiredText("your name", 2, 120),
  email,
  mobile: indianMobile,
  role: z.enum(SIGNUP_ROLES, { error: "Choose your role in the company." }),
  heardFrom: z.enum(HEARD_FROM).optional().or(z.literal("").transform(() => undefined)),
});

/** Everything /start sends to the server (startTrialAction). */
export const signupSchema = companyStep.extend(addressStep.shape).extend(detailsStep.shape).extend({
  /** Purpose keys ticked for each notice — only these count as granted. */
  consents: z.object({
    account_holder: z.array(z.string()).max(10),
    customer_terms: z.array(z.string()).max(10),
  }),
  /** Honeypot: a person leaves it empty. */
  website: z.string().optional(),
});

export type SignupInput = z.input<typeof signupSchema>;
export type SignupData = z.output<typeof signupSchema>;

/**
 * The app's sign-up screen (POST /api/v1/auth/sign-up): the same company
 * name, person, email and mobile rules as /start, plus the password the
 * app collects up front. `mobileNumber` comes out as 10 digits, or
 * undefined when left empty. Team size and industry are the app's own
 * free-form choices. Consent is checked by the route.
 */
export const appSignUpSchema = z.object({
  companyName,
  fullName: detailsStep.shape.name,
  email,
  mobileNumber: optionalIndianMobile,
  password: newPassword,
  teamSize: z.union([z.string().trim().max(20, "Choose your team size."), z.number()]).optional(),
  industry: optionalText("the industry", 120),
});
export type AppSignUpInput = z.input<typeof appSignUpSchema>;
