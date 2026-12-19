import express from 'express';
import { prisma } from './lib/prisma';
import { authenticate } from './core/middleware/auth';
import { getMe } from './modules/auth/auth.routes';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import hpp from 'hpp';
import passport from 'passport';
import { globalErrorHandler, notFoundHandler } from './core/middleware/errorHandler';
import env from './config/environment';

// Import routes
import authRoutes from './modules/auth/auth.routes';
import propertyRoutes from './modules/property/property.routes';
import roomRoutes from './modules/room/room.routes';
import bookingRoutes from './modules/booking/booking.routes';
import searchRoutes from './modules/search/search.routes';
import paymentRoutes from './modules/payment/payment.routes';
import reviewRoutes from './modules/review/review.routes';
import notificationRoutes from './modules/notification/notification.routes';
import inventoryRoutes from './modules/inventory/inventory.routes';
import userDashboardRoutes from './modules/dashboard/user-dashboard.routes';
import providerDashboardRoutes from './modules/dashboard/provider-dashboard.routes';
import adminDashboardRoutes from './modules/dashboard/admin-dashboard.routes';

const app = express();

// ─── Security Middleware ───
app.use(helmet({
  contentSecurityPolicy: env.NODE_ENV === 'production' ? undefined : false,
  crossOriginEmbedderPolicy: false,
}));

app.use(cors({
  origin: (origin, callback) => {
    // Local Next.js dev servers may move to another port when the default is occupied.
    const localDevOrigin = !env.isProduction && !!origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!origin || origin === env.FRONTEND_URL || localDevOrigin) callback(null, true);
    else callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Idempotency-Key'],
}));

// Rate limiting
const skipInTests = () => env.isTest;

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 200,
  message: { success: false, error: { code: 'RATE_LIMIT', message: 'Too many requests' } },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => skipInTests() || req.path.startsWith(`/api/${env.API_VERSION}/payments/webhook`),
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, error: { code: 'RATE_LIMIT', message: 'Too many auth attempts' } },
  skip: skipInTests,
});

app.use(generalLimiter);

// ─── Body Parsing ───
// Razorpay webhooks need the exact raw bytes to verify the signature (plan §7.3),
// so the raw parser is registered before the JSON parser.
app.use(`/api/${env.API_VERSION}/payments/webhook`, express.raw({ type: 'application/json', limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cookieParser());

// ─── Data Sanitization ───
// (express-mongo-sanitize removed: Prisma parameterises every query, so there are no operator-injection paths.)
app.use(hpp());
app.use(compression());

// Initialize Passport
app.use(passport.initialize());

// ─── Health Check ───
app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'healthy',
    service: 'restigo-api',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: env.NODE_ENV,
  });
});

// Readiness: only accept traffic once the database is connected (plan §16.2)
app.get('/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ ready: true, database: 'connected' });
  } catch {
    res.status(503).json({ ready: false, database: 'unavailable' });
  }
});

// ─── API Routes ───
const apiPrefix = `/api/${env.API_VERSION}`;

app.use(`${apiPrefix}/auth`, authLimiter, authRoutes);
app.get(`${apiPrefix}/users/me`, authenticate, getMe);
app.use(`${apiPrefix}/properties`, propertyRoutes);
app.use(`${apiPrefix}/rooms`, roomRoutes);
app.use(`${apiPrefix}/bookings`, bookingRoutes);
app.use(`${apiPrefix}/search`, searchRoutes);
app.use(`${apiPrefix}/payments`, paymentRoutes);

app.use(`${apiPrefix}/reviews`, reviewRoutes);
app.use(`${apiPrefix}/notifications`, notificationRoutes);
app.use(`${apiPrefix}/inventory`, inventoryRoutes);
app.use(`${apiPrefix}/dashboard/user`, userDashboardRoutes);
// Host and admin portals: plan paths (/host, /admin) plus the original /dashboard/* paths
app.use(`${apiPrefix}/host`, providerDashboardRoutes);
app.use(`${apiPrefix}/dashboard/provider`, providerDashboardRoutes);
app.use(`${apiPrefix}/admin`, adminDashboardRoutes);
app.use(`${apiPrefix}/dashboard/admin`, adminDashboardRoutes);

// ─── Error Handling ───
app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
