import { z } from 'zod';

/** PostgreSQL UUID primary keys (replaces the old MongoDB ObjectId checks). */
export const uuid = z.string().uuid('Invalid id');

export const isUuid = (value: unknown): value is string => uuid.safeParse(value).success;

export const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const paginate = (page: number, limit: number, total: number) => ({
  page, limit, total, pages: Math.ceil(total / limit),
});
