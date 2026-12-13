import { z } from 'zod';

export const PASSWORD_POLICY_REASONS = ['TOO_SHORT', 'TOO_LONG', 'SAME_AS_USERNAME'] as const;
export type PasswordPolicyReason = (typeof PASSWORD_POLICY_REASONS)[number];

export const loginSchema = z.strictObject({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.strictObject({
  current_password: z.string().min(1).max(1024),
  new_password: z.string().max(4096),
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
