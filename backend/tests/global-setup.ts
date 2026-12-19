import { execSync } from 'child_process';
import path from 'path';

/**
 * Applies migrations to the test database with `prisma migrate deploy` (non-destructive).
 * Refuses to run unless TEST_DATABASE_URL names a database containing "test", because each test
 * file truncates its tables.
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL database for tests (its name must contain "test").');
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/test/i.test(dbName)) {
    throw new Error(`Refusing to run tests against database "${dbName}": the name must contain "test".`);
  }
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
