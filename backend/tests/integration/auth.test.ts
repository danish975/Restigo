import { prisma } from '../../src/lib/prisma';
import { API, api, auth, startTestApp, stopTestApp, registerUser, staffUser } from '../helpers';

beforeAll(startTestApp);
afterAll(stopTestApp);

const register = (body: Record<string, unknown>) => api().post(`${API}/auth/register`).send(body);
const cookieFrom = (res: { headers: Record<string, unknown> }) =>
  String((res.headers['set-cookie'] as string[]).find((c) => c.startsWith('refreshToken='))!.split(';')[0]);

describe('registration and login', () => {
  it('registers with a normalised email and never returns the password hash', async () => {
    const res = await register({ email: '  Asha@Example.COM ', password: 'Passw0rdX', firstName: 'Asha', lastName: 'K' });
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email: 'asha@example.com', role: 'user' });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$argon2/);
    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'asha@example.com' } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);

    expect((await register({ email: 'asha@example.com', password: 'Passw0rdX', firstName: 'A', lastName: 'K' })).status).toBe(409);
  });

  it('enforces password rules and blocks self-registering as admin', async () => {
    expect((await register({ email: 'weak@example.com', password: 'short', firstName: 'A', lastName: 'B' })).status).toBe(422);
    expect((await register({ email: 'x@example.com', password: 'Passw0rdX', firstName: 'A', lastName: 'B', role: 'admin' })).status).toBe(422);
  });

  it('logs in, rejects wrong passwords with a generic message, and upgrades legacy bcrypt hashes', async () => {
    const bcrypt = await import('bcryptjs');
    await prisma.user.create({ data: { email: 'legacy@example.com', firstName: 'L', lastName: 'G', passwordHash: await bcrypt.hash('Passw0rdX', 10) } });
    const bad = await api().post(`${API}/auth/login`).send({ email: 'legacy@example.com', password: 'nope' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.message).toBe('Invalid email or password');
    const ok = await api().post(`${API}/auth/login`).send({ email: 'LEGACY@example.com', password: 'Passw0rdX' });
    expect(ok.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: 'legacy@example.com' } })).passwordHash).toMatch(/^\$argon2id\$/);
  });
});

describe('refresh token rotation', () => {
  it('rotates once; reusing an old token revokes every session', async () => {
    const res = await register({ email: 'rotate@example.com', password: 'Passw0rdX', firstName: 'R', lastName: 'T' });
    const first = cookieFrom(res);

    const refreshed = await api().post(`${API}/auth/refresh`).set('Cookie', first);
    expect(refreshed.status).toBe(200);
    const second = cookieFrom(refreshed);
    expect(second).not.toBe(first);

    const reuse = await api().post(`${API}/auth/refresh`).set('Cookie', first);
    expect(reuse.status).toBe(401);
    // The stolen-token response also killed the legitimate newer session
    expect((await api().post(`${API}/auth/refresh`).set('Cookie', second)).status).toBe(401);
    const tokens = await prisma.refreshToken.findMany({ where: { user: { email: 'rotate@example.com' } } });
    expect(tokens.every((t) => t.revokedAt !== null)).toBe(true);
    expect(tokens.every((t) => /^[a-f\d]{64}$/.test(t.tokenHash))).toBe(true); // stored hashed
  });

  it('logout revokes the session', async () => {
    const res = await register({ email: 'logout@example.com', password: 'Passw0rdX', firstName: 'L', lastName: 'O' });
    const cookie = cookieFrom(res);
    expect((await api().post(`${API}/auth/logout`).set('Cookie', cookie).set('Authorization', `Bearer ${res.body.data.accessToken}`)).status).toBe(200);
    expect((await api().post(`${API}/auth/refresh`).set('Cookie', cookie)).status).toBe(401);
  });
});

describe('password reset and email verification', () => {
  it('resets with a single-use token and revokes existing sessions', async () => {
    const res = await register({ email: 'reset@example.com', password: 'Passw0rdX', firstName: 'R', lastName: 'S' });
    const session = cookieFrom(res);

    const unknown = await api().post(`${API}/auth/forgot-password`).send({ email: 'nobody@example.com' });
    expect(unknown.status).toBe(200); // no account enumeration
    expect(unknown.body._devResetToken).toBeUndefined();

    // The raw token is only revealed in development; read it via the service path instead
    const { authService } = await import('../../src/modules/auth/auth.service');
    const token = (await authService.forgotPassword('reset@example.com'))!;
    expect((await api().post(`${API}/auth/reset-password`).send({ token, password: 'weak' })).status).toBe(422);
    expect((await api().post(`${API}/auth/reset-password`).send({ token, password: 'N3wPassword' })).status).toBe(200);
    expect((await api().post(`${API}/auth/reset-password`).send({ token, password: 'An0therOne' })).status).toBe(400);

    expect((await api().post(`${API}/auth/login`).send({ email: 'reset@example.com', password: 'N3wPassword' })).status).toBe(200);
    expect((await api().post(`${API}/auth/refresh`).set('Cookie', session)).status).toBe(401);
  });

  it('verifies email with a 6-digit code, limited attempts', async () => {
    await register({ email: 'verify@example.com', password: 'Passw0rdX', firstName: 'V', lastName: 'E' });
    const { authService } = await import('../../src/modules/auth/auth.service');
    const code = (await authService.requestVerificationCode('verify@example.com', 'verify_email'))!;
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await api().post(`${API}/auth/otp/verify`).send({ email: 'verify@example.com', code: wrong, purpose: 'verify_email' })).status).toBe(400);
    expect((await api().post(`${API}/auth/otp/verify`).send({ email: 'verify@example.com', code, purpose: 'verify_email' })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: 'verify@example.com' } })).isEmailVerified).toBe(true);
  });
});

describe('role-based access', () => {
  it('protects routes by role', async () => {
    const customer = await registerUser();
    const host = await registerUser('provider');
    const admin = await staffUser('admin');
    const support = await staffUser('support');

    expect((await api().get(`${API}/admin/overview`)).status).toBe(401);
    expect((await api().get(`${API}/admin/overview`).set(auth(customer))).status).toBe(403);
    expect((await api().get(`${API}/admin/overview`).set(auth(host))).status).toBe(403);
    expect((await api().get(`${API}/admin/overview`).set(auth(admin))).status).toBe(200);
    // support: read-only booking views, no admin dashboard or moderation
    expect((await api().get(`${API}/admin/bookings`).set(auth(support))).status).toBe(200);
    expect((await api().get(`${API}/admin/overview`).set(auth(support))).status).toBe(403);
    expect((await api().get(`${API}/host/overview`).set(auth(customer))).status).toBe(403);
    expect((await api().get(`${API}/users/me`).set(auth(customer))).body.data.user.id).toBe(customer.id);
  });
});
