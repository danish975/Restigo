/**
 * Runs before each test file's imports, so config/environment.ts sees these values.
 * Tests need TEST_DATABASE_URL pointing at a PostgreSQL database whose name contains "test".
 */
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
  DATABASE_POOL_MAX: '20',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789',
  JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef012345678',
  RAZORPAY_KEY_ID: '', // gateway is injected per test with setPaymentGateway()
  RAZORPAY_KEY_SECRET: 'test_key_secret',
  RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret',
  ENABLE_PAYMENT_SIMULATION: 'true',
  HOLD_DURATION_MINUTES: '10',
  TAX_RATE_BPS: '1800',
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '1', // never connected in tests
  RUN_WORKERS: 'false',
});
