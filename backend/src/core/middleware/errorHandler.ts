import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '../../lib/prisma';
import { isExclusionViolation } from '../utils/transaction';
import { AppError, ValidationError } from '../errors';
import { logger } from '../utils/logger';
import env from '../../config/environment';

export const globalErrorHandler = (
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  // Log the error
  if (err instanceof AppError && err.isOperational) {
    logger.warn({ err, statusCode: err.statusCode, code: err.code }, err.message);
  } else {
    logger.error({ err }, 'Unhandled error');
  }

  // Handle known operational errors
  if (err instanceof ValidationError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        errors: err.errors,
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    const errors: Record<string, string[]> = {};
    for (const issue of err.errors) {
      const path = issue.path.join('.') || '_';
      (errors[path] ??= []).push(issue.message);
    }
    res.status(422).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', errors },
    });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
      },
    });
    return;
  }

  // ─── Prisma / PostgreSQL errors ───
  if (isExclusionViolation(err)) {
    res.status(409).json({
      success: false,
      error: { code: 'CONFLICT', message: 'That time is no longer available for this room' },
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    const mapped: Record<string, [number, string, string]> = {
      P2002: [409, 'DUPLICATE_KEY', `A record with this ${(err.meta?.target as string[] | undefined)?.join(', ') ?? 'value'} already exists`],
      P2025: [404, 'NOT_FOUND', 'Resource not found'],
      P2003: [409, 'CONSTRAINT_VIOLATION', 'This record is referenced by other data or references missing data'],
      P2023: [400, 'INVALID_ID', 'Invalid resource identifier'],
      P2004: [422, 'CONSTRAINT_VIOLATION', 'The request violates a data constraint'],
    };
    const hit = mapped[err.code];
    if (hit) {
      res.status(hit[0]).json({ success: false, error: { code: hit[1], message: hit[2] } });
      return;
    }
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    res.status(400).json({ success: false, error: { code: 'BAD_REQUEST', message: 'Invalid request data' } });
    return;
  }

  // Handle JWT errors
  if (err.name === 'JsonWebTokenError') {
    res.status(401).json({
      success: false,
      error: {
        code: 'INVALID_TOKEN',
        message: 'Invalid authentication token',
      },
    });
    return;
  }

  if (err.name === 'TokenExpiredError') {
    res.status(401).json({
      success: false,
      error: {
        code: 'TOKEN_EXPIRED',
        message: 'Authentication token has expired',
      },
    });
    return;
  }

  // Unknown errors — don't leak internal details in production
  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: env.NODE_ENV === 'production'
        ? 'An unexpected error occurred'
        : err.message,
      ...(env.NODE_ENV !== 'production' && { stack: err.stack }),
    },
  });
};

// 404 handler for unmatched routes
export const notFoundHandler = (req: Request, _res: Response, next: NextFunction): void => {
  next(new AppError(`Route ${req.method} ${req.originalUrl} not found`, 404, 'ROUTE_NOT_FOUND'));
};
