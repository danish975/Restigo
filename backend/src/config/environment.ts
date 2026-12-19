import { cleanEnv, str, port, num, bool } from 'envalid';
import dotenv from 'dotenv';

dotenv.config();

// Fail safe: an unset NODE_ENV means production, so dev-only shortcuts
// (payment simulation, OTPs in responses, default secrets) are never on by accident.
// For local development, set NODE_ENV=development in backend/.env.
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}
const isProduction = process.env.NODE_ENV === 'production';

// In production, secrets have no defaults: the server refuses to start without them.
const devSecret = (value: string) => (isProduction ? {} : { default: value });

const env = cleanEnv(process.env, {
  NODE_ENV: str({ choices: ['development', 'production', 'test'] }),
  PORT: port({ default: 5000 }),
  API_VERSION: str({ default: 'v1' }),

  // PostgreSQL (required; e.g. postgresql://user:password@localhost:5432/restigo)
  DATABASE_URL: str(isProduction ? {} : { default: 'postgresql://restigo:restigo@localhost:5432/restigo' }),
  DATABASE_POOL_MAX: num({ default: 10 }),

  // Redis
  REDIS_HOST: str({ default: 'localhost' }),
  REDIS_PORT: port({ default: 6379 }),
  REDIS_PASSWORD: str({ default: '' }),

  // JWT
  JWT_ACCESS_SECRET: str(devSecret('dev-access-secret-change-me')),
  JWT_REFRESH_SECRET: str(devSecret('dev-refresh-secret-change-me')),
  JWT_ACCESS_EXPIRY: str({ default: '15m' }),
  JWT_REFRESH_EXPIRY: str({ default: '7d' }),

  // Google OAuth
  GOOGLE_CLIENT_ID: str({ default: '' }),
  GOOGLE_CLIENT_SECRET: str({ default: '' }),
  GOOGLE_CALLBACK_URL: str({ default: 'http://localhost:5000/api/v1/auth/google/callback' }),

  // Razorpay (test-mode keys start with rzp_test_)
  RAZORPAY_KEY_ID: str({ default: '' }),
  RAZORPAY_KEY_SECRET: str({ default: '' }),
  RAZORPAY_WEBHOOK_SECRET: str({ default: '' }),

  // Resend
  RESEND_API_KEY: str({ default: '' }),
  FROM_EMAIL: str({ default: 'bookings@restigo.app' }),

  // Twilio
  TWILIO_ACCOUNT_SID: str({ default: '' }),
  TWILIO_AUTH_TOKEN: str({ default: '' }),
  TWILIO_PHONE_NUMBER: str({ default: '' }),

  // ML Service
  ML_SERVICE_URL: str({ default: 'http://localhost:8000' }),

  // Frontend
  FRONTEND_URL: str({ default: 'http://localhost:3000' }),

  // Booking
  // Long enough to finish Razorpay checkout (UPI/OTP flows); expiry also re-checked on every hold.
  HOLD_DURATION_MINUTES: num({ default: 10 }),
  LOCK_TTL_MS: num({ default: 10000 }),

  // Pricing: GST rate in basis points applied to the room subtotal (1800 = 18%).
  TAX_RATE_BPS: num({ default: 1800 }),

  // How often the in-process maintenance tick runs when Redis/BullMQ is unavailable.
  MAINTENANCE_INTERVAL_MS: num({ default: 60_000 }),

  // Run background workers inside the API process. Set false when a separate `npm run worker`
  // process is deployed.
  RUN_WORKERS: bool({ default: true }),

  // pino level: fatal | error | warn | info | debug | trace | silent
  LOG_LEVEL: str({ default: isProduction ? 'info' : 'debug' }),

  // Fake payments (simulated orders + /payments/simulate-success). On by default only outside production.
  // Setting this to true in production lets anyone confirm bookings without paying.
  ENABLE_PAYMENT_SIMULATION: bool({ default: !isProduction }),
});

if (env.isProduction) {
  const weak = (secret: string) => secret.length < 32 || /change|your-|secret-key/i.test(secret);
  const problems: string[] = [];
  if (weak(env.JWT_ACCESS_SECRET)) problems.push('JWT_ACCESS_SECRET');
  if (weak(env.JWT_REFRESH_SECRET)) problems.push('JWT_REFRESH_SECRET');
  if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) problems.push('JWT secrets must differ');
  if (problems.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      `Refusing to start in production: weak or placeholder secrets (${problems.join(', ')}). ` +
      'Use random values of at least 32 characters, or set NODE_ENV=development for local development.'
    );
    process.exit(1);
  }
}

export default env;
