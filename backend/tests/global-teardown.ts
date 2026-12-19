export default async function globalTeardown(): Promise<void> {
  // Nothing to stop: tests use an external PostgreSQL database (TEST_DATABASE_URL).
}
