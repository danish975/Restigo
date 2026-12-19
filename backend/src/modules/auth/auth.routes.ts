import { Router, Request, Response, NextFunction, CookieOptions } from 'express';
import { authService } from './auth.service';
import { validate } from '../../core/middleware/validate';
import { authenticate } from '../../core/middleware/auth';
import {
  registerDto, loginDto, otpRequestDto, otpVerifyDto, forgotPasswordDto, resetPasswordDto,
} from './auth.dto';
import { StatusCodes } from 'http-status-codes';
import passport from '../../config/passport';
import { notificationQueue } from '../../config/bull';
import { logger } from '../../core/utils/logger';
import env from '../../config/environment';

const router = Router();

const refreshCookie: CookieOptions = {
  httpOnly: true,
  secure: env.isProduction,
  sameSite: 'strict',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Queues an auth email (verification code / reset link). Delivery runs in the notification
 * worker; in development the token is also returned in the response so flows can be tested
 * without an email provider.
 */
const queueAuthEmail = async (template: string, email: string, payload: Record<string, string>) => {
  if (notificationQueue) {
    await notificationQueue.add(template, { email, ...payload });
  } else {
    logger.warn({ template }, 'Notification queue unavailable; auth email not queued');
  }
};

// POST /auth/register
router.post('/register', validate(registerDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await authService.register(req.body);
    res.cookie('refreshToken', result.refreshToken, refreshCookie);
    res.status(StatusCodes.CREATED).json({ success: true, data: { user: result.user, accessToken: result.accessToken } });
  } catch (error) { next(error); }
});

// POST /auth/login
router.post('/login', validate(loginDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await authService.login(req.body);
    res.cookie('refreshToken', result.refreshToken, refreshCookie);
    res.status(StatusCodes.OK).json({ success: true, data: { user: result.user, accessToken: result.accessToken } });
  } catch (error) { next(error); }
});

// POST /auth/refresh — rotates the refresh token (cookie or body)
router.post('/refresh', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.cookies?.refreshToken || req.body?.refreshToken;
    if (!token || typeof token !== 'string') {
      res.status(StatusCodes.BAD_REQUEST).json({ success: false, error: { code: 'BAD_REQUEST', message: 'Refresh token required' } });
      return;
    }
    const result = await authService.refreshAccessToken(token);
    res.cookie('refreshToken', result.refreshToken, refreshCookie);
    res.status(StatusCodes.OK).json({ success: true, data: { accessToken: result.accessToken } });
  } catch (error) { next(error); }
});

// POST /auth/otp/request — email/phone verification code
router.post('/otp/request', validate(otpRequestDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = await authService.requestVerificationCode(req.body.email, req.body.purpose);
    if (code) await queueAuthEmail('auth-verification-code', req.body.email, { code, purpose: req.body.purpose });
    // Same response whether or not the account exists
    res.status(StatusCodes.OK).json({
      success: true,
      message: 'If that account exists, a code has been sent',
      ...(env.isDevelopment && code && { _devOtp: code }),
    });
  } catch (error) { next(error); }
});

// POST /auth/otp/verify
router.post('/otp/verify', validate(otpVerifyDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await authService.verifyCode(req.body.email, req.body.code, req.body.purpose);
    res.status(StatusCodes.OK).json({ success: true, message: 'Verification successful' });
  } catch (error) { next(error); }
});

// POST /auth/forgot-password
router.post('/forgot-password', validate(forgotPasswordDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = await authService.forgotPassword(req.body.email);
    if (token) {
      await queueAuthEmail('auth-password-reset', req.body.email, {
        resetUrl: `${env.FRONTEND_URL}/reset-password?token=${token}`,
      });
    }
    res.status(StatusCodes.OK).json({
      success: true,
      message: 'If that account exists, a reset link has been sent',
      ...(env.isDevelopment && token && { _devResetToken: token }),
    });
  } catch (error) { next(error); }
});

// POST /auth/reset-password
router.post('/reset-password', validate(resetPasswordDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await authService.resetPassword(req.body.token, req.body.password);
    res.clearCookie('refreshToken');
    res.status(StatusCodes.OK).json({ success: true, message: 'Password updated. Please log in again.' });
  } catch (error) { next(error); }
});

// POST /auth/logout
router.post('/logout', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.cookies?.refreshToken || req.body?.refreshToken;
    await authService.logout(req.user!.userId, typeof token === 'string' ? token : undefined);
    res.clearCookie('refreshToken');
    res.status(StatusCodes.OK).json({ success: true, message: 'Logged out' });
  } catch (error) { next(error); }
});

// GET /auth/me (also /users/me in app.ts)
export const getMe = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await authService.getProfile(req.user!.userId);
    res.status(StatusCodes.OK).json({ success: true, data: { user } });
  } catch (error) { next(error); }
};
router.get('/me', authenticate, getMe);

// ─── Google OAuth ───
router.get('/google', passport.authenticate('google', { scope: ['profile', 'email'], session: false }));

router.get('/google/callback',
  passport.authenticate('google', { session: false, failureRedirect: `${env.FRONTEND_URL}/login?error=auth_failed` }),
  (req: Request, res: Response) => {
    const result = req.user as unknown as { accessToken: string; refreshToken: string };
    res.cookie('refreshToken', result.refreshToken, refreshCookie);
    res.redirect(`${env.FRONTEND_URL}/auth/callback?token=${result.accessToken}`);
  }
);

export default router;
