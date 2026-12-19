import { z } from 'zod';

const email = z.string().trim().toLowerCase().pipe(z.string().email('Invalid email address'));

export const password = z.string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Z]/, 'Must contain an uppercase letter')
  .regex(/[0-9]/, 'Must contain a number');

export const registerDto = z.object({
  email,
  password,
  firstName: z.string().trim().min(1).max(50),
  lastName: z.string().trim().min(1).max(50),
  phone: z.string().trim().max(20).optional(),
  // Customers and hosts self-register; admin/support accounts are created by admins.
  role: z.enum(['user', 'provider']).default('user'),
}).strict();

export const loginDto = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(128),
});

export const otpRequestDto = z.object({
  email,
  purpose: z.enum(['verify_email', 'verify_phone']),
});

export const otpVerifyDto = z.object({
  email,
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
  purpose: z.enum(['verify_email', 'verify_phone']),
});

export const forgotPasswordDto = z.object({ email });

export const resetPasswordDto = z.object({
  token: z.string().regex(/^[a-f\d]{64}$/i, 'Invalid reset token'),
  password,
});

export type RegisterDto = z.infer<typeof registerDto>;
export type LoginDto = z.infer<typeof loginDto>;
