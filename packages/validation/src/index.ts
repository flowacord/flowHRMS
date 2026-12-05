/**
 * @flowhrms/validation — one set of zod schemas for the website, the mobile
 * app and the API routes, so all three accept and reject the same input
 * with the same messages.
 *
 *   primitives    email, Indian mobile, passwords, names, pincode, dates
 *   mobile        masking a mobile number, sign-in identifier, country list
 *   catalog      fixed option lists (industries, states, blood groups, …)
 *   auth          sign in, forgot password, set and change password, invitations
 *   signup        start a free trial (website steps, app sign-up)
 *   employees     add a person, edit their record
 *   profile       a person editing their own details
 *   leave         ask for leave, decide on it
 *   tasks         assign a task, proof notes, review proof
 *   organisation  departments, designations, locations
 *   company       company name, time zone, brand and registration details
 */
export * from "./primitives";
export * from "./mobile";
export * from "./catalog";
export * from "./auth";
export * from "./signup";
export * from "./employees";
export * from "./profile";
export * from "./leave";
export * from "./tasks";
export * from "./organisation";
export * from "./company";
export * from "./consent";
