import fs from 'fs';
import path from 'path';
import { prisma } from './prisma';
import { logger } from '../core/utils/logger';

/**
 * Refuses to start against a database that is missing migrations, instead of failing later on
 * a missing column or constraint. Apply migrations with `npx prisma migrate deploy`.
 */
export const assertMigrationsApplied = async (): Promise<void> => {
  const dir = path.resolve(__dirname, '../../prisma/migrations');
  if (!fs.existsSync(dir)) {
    logger.warn({ dir }, 'Migrations folder not found; skipping migration check');
    return;
  }
  const expected = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

  let applied: string[];
  try {
    const rows = await prisma.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    applied = rows.map((r) => r.migration_name);
  } catch {
    throw new Error('Database has no migrations applied. Run `npx prisma migrate deploy` first.');
  }

  const missing = expected.filter((name) => !applied.includes(name));
  if (missing.length > 0) {
    throw new Error(`Database is missing migrations: ${missing.join(', ')}. Run \`npx prisma migrate deploy\`.`);
  }
};
