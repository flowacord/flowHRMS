import { z } from "zod";
import { email, newPassword, signInPassword } from "./primitives";

/** Sign in, on the website and in the app, and POST /api/v1/auth/sign-in. */
export const signInSchema = z.object({
  email,
  password: signInPassword,
});
export type SignInInput = z.input<typeof signInSchema>;

/** Ask for a password-reset email. */
export const forgotPasswordSchema = z.object({ email });
export type ForgotPasswordInput = z.input<typeof forgotPasswordSchema>;

/** Choose a new password from a reset link or an invitation. */
export const setPasswordSchema = z
  .object({
    password: newPassword,
    confirmPassword: z.string({ error: "Type the password again." }),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "The two passwords don't match.",
  });
export type SetPasswordInput = z.input<typeof setPasswordSchema>;

/** Change your own password while signed in (Account). */
export const changePasswordSchema = z
  .object({
    // Checked against the account, like a sign-in: never the new-password rules.
    currentPassword: z
      .string({ error: "Enter your current password." })
      .min(1, "Enter your current password.")
      .max(200, "That password is too long."),
    newPassword,
    confirmPassword: z.string({ error: "Type the new password again." }),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "The two passwords don't match.",
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    message: "Choose a password different from your current one.",
  });
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

/**
 * Accept an invitation (acceptInviteAction). The password is optional only
 * because someone already signed in to the invited account links it
 * without choosing one; when sent, it follows the new-password rules.
 */
export const acceptInviteSchema = z.object({
  token: z.string().min(20),
  password: newPassword.optional(),
  /** Purpose keys ticked per notice shown on the page. */
  consents: z.record(z.string(), z.array(z.string()).max(10)).optional(),
});
export type AcceptInviteInput = z.input<typeof acceptInviteSchema>;
