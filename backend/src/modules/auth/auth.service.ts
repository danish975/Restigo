import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import type { User, AuthTokenPurpose } from '../../generated/prisma/client';
import { hashPassword, verifyPassword, needsRehash } from './password';
import { UnauthorizedError, BadRequestError, ConflictError } from '../../core/errors';
import { isUniqueViolation } from '../../core/utils/transaction';
import { logger } from '../../core/utils/logger';
import env from '../../config/environment';
import type { RegisterDto, LoginDto } from './auth.dto';

/** Tokens and one-time codes are stored as SHA-256 hashes, never in plain text. */
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

const OTP_TTL_MS = 10 * 60_000;
const RESET_TTL_MS = 30 * 60_000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_SESSIONS = 5;

/** Public user shape returned by the API (never includes the password hash). */
export const toUserDTO = (user: User) => ({
  id: user.id,
  email: user.email,
  firstName: user.firstName,
  lastName: user.lastName,
  phone: user.phone,
  avatar: user.avatarUrl,
  role: user.role,
  authProvider: user.authProvider,
  isEmailVerified: user.isEmailVerified,
  isPhoneVerified: user.isPhoneVerified,
  preferences: user.preferences,
  lastLoginAt: user.lastLoginAt,
  createdAt: user.createdAt,
});
export type UserDTO = ReturnType<typeof toUserDTO>;

type AuthResult = { user: UserDTO; accessToken: string; refreshToken: string };

const parseDurationMs = (value: string): number => {
  const match = /^(\d+)\s*([smhd])$/.exec(value.trim());
  if (!match) return 7 * 24 * 3_600_000;
  return Number(match[1]) * { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as 's' | 'm' | 'h' | 'd'];
};

export class AuthService {
  async register(data: RegisterDto): Promise<AuthResult> {
    try {
      const user = await prisma.user.create({
        data: {
          email: data.email,
          passwordHash: await hashPassword(data.password),
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone,
          role: data.role ?? 'user',
          authProvider: 'local',
        },
      });
      logger.info({ userId: user.id }, 'User registered');
      return { user: toUserDTO(user), ...(await this.issueTokens(user)) };
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError('An account with this email already exists');
      throw error;
    }
  }

  async login(data: LoginDto): Promise<AuthResult> {
    const user = await prisma.user.findUnique({ where: { email: data.email } });
    // Same message for unknown email and wrong password (no account enumeration)
    if (!user || !(await verifyPassword(user.passwordHash, data.password))) {
      throw new UnauthorizedError('Invalid email or password');
    }
    if (!user.isActive) throw new UnauthorizedError('Account is deactivated');

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: new Date(),
        // Upgrade legacy bcrypt / outdated Argon2 hashes now that we know the plaintext
        ...(needsRehash(user.passwordHash) && { passwordHash: await hashPassword(data.password) }),
      },
    });
    logger.info({ userId: user.id }, 'User logged in');
    return { user: toUserDTO(updated), ...(await this.issueTokens(updated)) };
  }

  /** Google OAuth: links to an existing account by verified email, or creates one. */
  async googleAuth(profile: { id: string; email: string; firstName: string; lastName: string; avatar?: string }): Promise<AuthResult> {
    const email = profile.email.toLowerCase();
    const existing = await prisma.user.findFirst({ where: { OR: [{ googleId: profile.id }, { email }] } });
    const user = existing
      ? await prisma.user.update({
        where: { id: existing.id },
        data: {
          googleId: existing.googleId ?? profile.id,
          isEmailVerified: true,
          lastLoginAt: new Date(),
          avatarUrl: existing.avatarUrl ?? profile.avatar,
        },
      })
      : await prisma.user.create({
        data: {
          email,
          firstName: profile.firstName || 'Guest',
          lastName: profile.lastName || '-',
          avatarUrl: profile.avatar,
          googleId: profile.id,
          authProvider: 'google',
          isEmailVerified: true,
          lastLoginAt: new Date(),
        },
      });
    if (!user.isActive) throw new UnauthorizedError('Account is deactivated');
    return { user: toUserDTO(user), ...(await this.issueTokens(user)) };
  }

  /**
   * Rotates a refresh token. The old token is revoked in the same statement that checks it is
   * still valid, so it can be used exactly once even under concurrent refreshes. Presenting an
   * already-used token revokes every session for that user (token theft detection).
   */
  async refreshAccessToken(oldRefreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    let decoded: { userId: string };
    try {
      decoded = jwt.verify(oldRefreshToken, env.JWT_REFRESH_SECRET) as { userId: string };
    } catch {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    const consumed = await prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(oldRefreshToken), userId: decoded.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date() },
    });
    if (consumed.count === 0) {
      await prisma.refreshToken.updateMany({ where: { userId: decoded.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      logger.warn({ userId: decoded.userId }, 'Refresh token reuse detected — all sessions revoked');
      throw new UnauthorizedError('Invalid refresh token — all sessions revoked');
    }

    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user || !user.isActive) throw new UnauthorizedError('Invalid refresh token');
    return this.issueTokens(user);
  }

  async logout(userId: string, refreshToken?: string): Promise<void> {
    if (refreshToken) {
      await prisma.refreshToken.updateMany({
        where: { userId, tokenHash: sha256(refreshToken), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    logger.info({ userId }, 'User logged out');
  }

  async getProfile(userId: string): Promise<UserDTO> {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive) throw new UnauthorizedError('Account not found');
    return toUserDTO(user);
  }

  /**
   * Issues a 6-digit verification code (email or phone). Returns the code so the caller can
   * deliver it; returns null for unknown emails so callers can't enumerate accounts.
   */
  async requestVerificationCode(email: string, purpose: 'verify_email' | 'verify_phone'): Promise<string | null> {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return null;
    const code = crypto.randomInt(100000, 1000000).toString();
    await this.storeToken(user.id, purpose, sha256(`${user.id}:${code}`), OTP_TTL_MS);
    return code;
  }

  async verifyCode(email: string, code: string, purpose: 'verify_email' | 'verify_phone'): Promise<void> {
    const user = await prisma.user.findUnique({ where: { email } });
    const token = user && await prisma.authToken.findFirst({
      where: { userId: user.id, purpose, usedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!user || !token) throw new BadRequestError('No verification request found');
    if (token.expiresAt <= new Date()) throw new BadRequestError('This code has expired. Request a new one.');
    if (token.attempts >= MAX_OTP_ATTEMPTS) throw new BadRequestError('Too many attempts. Request a new code.');

    if (token.tokenHash !== sha256(`${user.id}:${code}`)) {
      await prisma.authToken.update({ where: { id: token.id }, data: { attempts: { increment: 1 } } });
      throw new BadRequestError('Invalid code');
    }

    await prisma.$transaction([
      prisma.authToken.update({ where: { id: token.id }, data: { usedAt: new Date() } }),
      prisma.user.update({
        where: { id: user.id },
        data: purpose === 'verify_email' ? { isEmailVerified: true } : { isPhoneVerified: true },
      }),
    ]);
  }

  /** Starts a password reset. Returns the raw token for delivery, or null for unknown emails. */
  async forgotPassword(email: string): Promise<string | null> {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive || !user.passwordHash) return null;
    const token = crypto.randomBytes(32).toString('hex');
    await this.storeToken(user.id, 'reset_password', sha256(token), RESET_TTL_MS);
    return token;
  }

  /** Completes a reset: single-use token, new Argon2id hash, every session revoked. */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    const now = new Date();
    const record = await prisma.authToken.findFirst({
      where: { tokenHash: sha256(token), purpose: 'reset_password', usedAt: null, expiresAt: { gt: now } },
    });
    if (!record) throw new BadRequestError('This reset link is invalid or has expired');

    const passwordHash = await hashPassword(newPassword);
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.authToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: now } });
      if (claimed.count === 0) throw new BadRequestError('This reset link has already been used');
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: now } });
    });
    logger.info({ userId: record.userId }, 'Password reset completed');
  }

  private async storeToken(userId: string, purpose: AuthTokenPurpose, tokenHash: string, ttlMs: number) {
    await prisma.$transaction([
      // Only the newest token of each purpose stays valid
      prisma.authToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } }),
      prisma.authToken.create({ data: { userId, purpose, tokenHash, expiresAt: new Date(Date.now() + ttlMs) } }),
    ]);
  }

  private async issueTokens(user: User): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      env.JWT_ACCESS_SECRET,
      { expiresIn: env.JWT_ACCESS_EXPIRY as jwt.SignOptions['expiresIn'] }
    );
    // jti makes every refresh token unique, even two issued in the same second
    const refreshToken = jwt.sign(
      { userId: user.id, jti: crypto.randomUUID() },
      env.JWT_REFRESH_SECRET,
      { expiresIn: env.JWT_REFRESH_EXPIRY as jwt.SignOptions['expiresIn'] }
    );

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRY)),
      },
    });

    // Keep only the most recent sessions active
    const active = await prisma.refreshToken.findMany({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      skip: MAX_SESSIONS,
      select: { id: true },
    });
    if (active.length > 0) {
      await prisma.refreshToken.updateMany({ where: { id: { in: active.map((t) => t.id) } }, data: { revokedAt: new Date() } });
    }
    return { accessToken, refreshToken };
  }
}

export const authService = new AuthService();
