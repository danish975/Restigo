import { prisma } from '../../src/lib/prisma';
import { bookingService } from '../../src/modules/booking/booking.service';
import { isExclusionViolation } from '../../src/core/utils/transaction';
import {
  API, api, auth, startTestApp, stopTestApp, registerUser, createListing, stay, holdBody, TestUser, Listing,
} from '../helpers';

let host: TestUser;
let guest: TestUser;
let otherGuest: TestUser;

beforeAll(async () => {
  await startTestApp();
  host = await registerUser('provider');
  guest = await registerUser();
  otherGuest = await registerUser();
});
afterAll(stopTestApp);

const hold = (user: TestUser, listing: Listing, interval: { startsAt: string; endsAt: string }, key?: string) => {
  const req = api().post(`${API}/bookings/hold`).set(auth(user));
  if (key) req.set('Idempotency-Key', key);
  return req.send(holdBody(listing, interval));
};

describe('concurrency (plan §15 key demonstration)', () => {
  it('50 simultaneous holds on one physical room produce exactly one reservation', async () => {
    const listing = await createListing(host.id, { units: 1 });
    const interval = stay(3, 2);
    const users = await Promise.all(Array.from({ length: 10 }, () => registerUser()));

    const started = Date.now();
    const responses = await Promise.all(Array.from({ length: 50 }, (_, i) => hold(users[i % 10], listing, interval)));
    const elapsedMs = Date.now() - started;
    const statuses = responses.map((r) => r.status);
    // eslint-disable-next-line no-console
    console.log(`concurrency (1 unit): 50 requests in ${elapsedMs}ms → ${statuses.filter((s) => s === 201).length} created, ${statuses.filter((s) => s === 409).length} conflict`);

    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(49);
    expect(await prisma.booking.count({ where: { roomTypeId: listing.roomTypeId, status: 'held' } })).toBe(1);
  });

  it('with 3 units, 50 overlapping requests fill exactly 3 rooms — never the same room twice', async () => {
    const listing = await createListing(host.id, { units: 3 });
    const users = await Promise.all(Array.from({ length: 10 }, () => registerUser()));
    // Overlapping (not identical) intervals
    const responses = await Promise.all(Array.from({ length: 50 }, (_, i) => hold(users[i % 10], listing, stay(3 + (i % 2), 2))));
    // Every interval overlaps every other, so at most one booking per unit can succeed
    expect(responses.filter((r) => r.status === 201)).toHaveLength(3);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(47);

    const active = await prisma.booking.findMany({ where: { roomTypeId: listing.roomTypeId, status: 'held' }, orderBy: { startsAt: 'asc' } });
    for (const a of active) {
      for (const b of active) {
        if (a.id !== b.id && a.roomUnitId === b.roomUnitId) {
          expect(a.startsAt < b.occupiedUntil && b.startsAt < a.occupiedUntil).toBe(false);
        }
      }
    }
    expect(new Set(active.map((b) => b.roomUnitId)).size).toBe(3);
  });

  it('the database rejects an overlapping active booking even if application checks are bypassed', async () => {
    const listing = await createListing(host.id, { units: 1 });
    const res = await hold(guest, listing, stay(5, 2));
    const existing = await prisma.booking.findUniqueOrThrow({ where: { id: res.body.data.booking.id } });
    const clone = { ...existing, id: undefined, bookingCode: 'RST-CLONE0001', idempotencyKey: 'clone-1', metadata: {} } as any;
    delete clone.id;
    delete clone.confirmedPaymentId;
    const error = await prisma.booking.create({ data: clone }).catch((e) => e);
    expect(isExclusionViolation(error)).toBe(true);

    // The same interval is fine once the first booking is no longer active
    await prisma.booking.update({ where: { id: existing.id }, data: { status: 'cancelled', holdExpiresAt: null } });
    await expect(prisma.booking.create({ data: { ...clone, idempotencyKey: 'clone-2', bookingCode: 'RST-CLONE0002' } })).resolves.toBeTruthy();
  });
});

describe('overlap rules', () => {
  it('overlapping intervals conflict; a stay may start exactly when the previous ends', async () => {
    const listing = await createListing(host.id, { units: 1 });
    expect((await hold(guest, listing, stay(3, 2))).status).toBe(201);              // [3h, 5h)
    expect((await hold(otherGuest, listing, stay(4, 2))).status).toBe(409);         // [4h, 6h) overlaps
    expect((await hold(otherGuest, listing, stay(5, 2))).status).toBe(201);         // [5h, 7h) adjacent
  });

  it('respects the cleaning buffer between stays', async () => {
    const listing = await createListing(host.id, { units: 1, turnoverMinutes: 60 });
    expect((await hold(guest, listing, stay(3, 2))).status).toBe(201);              // occupied until 6h
    expect((await hold(otherGuest, listing, stay(5, 1))).status).toBe(409);         // starts inside the buffer
    expect((await hold(otherGuest, listing, stay(6, 1))).status).toBe(201);
  });

  it('host blocks and bookings exclude each other', async () => {
    const listing = await createListing(host.id, { units: 1 });
    const booked = stay(3, 2);
    expect((await hold(guest, listing, booked)).status).toBe(201);

    const blockOverBooking = await api().post(`${API}/inventory/blocks`).set(auth(host))
      .send({ roomUnitId: listing.unitIds[0], ...stay(4, 2), reason: 'Maintenance' });
    expect(blockOverBooking.status).toBe(409);

    const block = await api().post(`${API}/inventory/blocks`).set(auth(host))
      .send({ roomUnitId: listing.unitIds[0], ...stay(8, 2), reason: 'Deep clean' });
    expect(block.status).toBe(201);
    expect((await hold(otherGuest, listing, stay(9, 1))).status).toBe(409);

    const overlappingBlock = await api().post(`${API}/inventory/blocks`).set(auth(host))
      .send({ roomUnitId: listing.unitIds[0], ...stay(9, 2), reason: 'Again' });
    expect(overlappingBlock.status).toBe(409);
  });
});

describe('hold rules', () => {
  it('validates whole hours, policy limits and capacity on the server', async () => {
    const listing = await createListing(host.id, { minHours: 2, maxHours: 3 });
    const base = stay(3, 2);
    const offHour = { startsAt: new Date(new Date(base.startsAt).getTime() + 30 * 60_000).toISOString(), endsAt: base.endsAt };
    expect((await hold(guest, listing, offHour)).body.error.message).toMatch(/on the hour|whole hours/);
    expect((await hold(guest, listing, stay(3, 1))).body.error.message).toMatch(/Minimum stay/);
    expect((await hold(guest, listing, stay(3, 4))).body.error.message).toMatch(/Maximum stay/);
    expect((await hold(guest, listing, stay(-2, 2))).body.error.message).toMatch(/already started/);
    const tooMany = await api().post(`${API}/bookings/hold`).set(auth(guest))
      .send({ ...holdBody(listing, base), guests: { adults: 5, children: 0 } });
    expect(tooMany.body.error.message).toMatch(/fits/);
  });

  it('stores the server price snapshot in paise and rejects client-sent prices', async () => {
    const listing = await createListing(host.id, { price: 999.5 });
    const res = await hold(guest, listing, stay(3, 2));
    expect(res.status).toBe(201);
    expect(res.body.data.booking.pricing).toMatchObject({ subtotalPaise: 199900, taxesPaise: 35982, totalPaise: 235882 });
    const tampered = await api().post(`${API}/bookings/hold`).set(auth(guest)).send({ ...holdBody(listing, stay(6, 2)), totalPaise: 1 });
    expect(tampered.status).toBe(422);
  });

  it('a lapsed hold is not valid inventory, even before the expiry worker runs (plan §5.3)', async () => {
    const listing = await createListing(host.id, { units: 1 });
    const interval = stay(3, 2);
    const first = await hold(guest, listing, interval);
    await prisma.booking.update({ where: { id: first.body.data.booking.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });

    expect((await hold(otherGuest, listing, interval)).status).toBe(201);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: first.body.data.booking.id } })).status).toBe('expired');
  });

  it('replays the same hold for a repeated Idempotency-Key, even when sent concurrently', async () => {
    const listing = await createListing(host.id, { units: 3 });
    const interval = stay(3, 2);
    const [one, two, three] = await Promise.all([1, 2, 3].map(() => hold(guest, listing, interval, 'hold-key-12345678')));
    expect([one.status, two.status, three.status].sort()).toEqual([200, 200, 201]);
    expect(new Set([one, two, three].map((r) => r.body.data.booking.id)).size).toBe(1);
    expect(await prisma.booking.count({ where: { roomTypeId: listing.roomTypeId } })).toBe(1);
  });

  it('the expiry sweep frees the room and is safe to repeat', async () => {
    const listing = await createListing(host.id, { units: 1 });
    const res = await hold(guest, listing, stay(3, 2));
    const id = res.body.data.booking.id;
    await prisma.booking.update({ where: { id }, data: { holdExpiresAt: new Date(Date.now() - 1) } });

    expect(await bookingService.expireStaleHolds()).toBeGreaterThanOrEqual(1);
    expect(await bookingService.expireBooking(id)).toBe(false);
    expect((await hold(otherGuest, listing, stay(3, 2))).status).toBe(201);
  });

  it('quote reports price and availability without reserving', async () => {
    const listing = await createListing(host.id, { units: 2 });
    const quote = await api().post(`${API}/bookings/quote`).send(holdBody(listing, stay(3, 3)));
    expect(quote.status).toBe(200);
    expect(quote.body.data).toMatchObject({ availableUnits: 2, totalDurationMinutes: 180 });
    expect(await prisma.booking.count({ where: { roomTypeId: listing.roomTypeId } })).toBe(0);
  });
});

describe('availability view', () => {
  it('shows per-hour free units in the property timezone', async () => {
    const listing = await createListing(host.id, { units: 2, is24Hours: false, openHour: 8, closeHour: 20 });
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const res = await api().get(`${API}/search/slots`).query({ roomId: listing.roomTypeId, date: day });
    expect(res.status).toBe(200);
    expect(res.body.data.slots).toHaveLength(12);
    expect(res.body.data.slots[0]).toMatchObject({ startTime: '08:00', endTime: '09:00', availableUnits: 2, bookable: true, basePrice: 999.5 });
  });
});

describe('authorization and lifecycle', () => {
  it("a customer can't read or cancel another customer's booking", async () => {
    const listing = await createListing(host.id);
    const id = (await hold(guest, listing, stay(3, 2))).body.data.booking.id;

    expect((await api().get(`${API}/bookings/${id}`).set(auth(otherGuest))).status).toBe(404);
    expect((await api().post(`${API}/bookings/${id}/cancel`).set(auth(otherGuest)).send({ reason: 'not mine' })).status).toBe(404);
    expect((await api().get(`${API}/bookings/${id}`).set(auth(guest))).status).toBe(200);
    expect((await api().get(`${API}/bookings/${id}`).set(auth(host))).status).toBe(200);
  });

  it('check-in / check-out follow the state machine and host ownership', async () => {
    const otherHost = await registerUser('provider');
    const listing = await createListing(host.id);
    const id = (await hold(guest, listing, stay(0, 2))).body.data.booking.id; // starts within the hour
    const act = (u: TestUser, action: string) => api().post(`${API}/bookings/${id}/${action}`).set(auth(u)).send();

    expect((await act(host, 'check-in')).status).toBe(400); // still only held
    await prisma.booking.update({ where: { id }, data: { status: 'confirmed', holdExpiresAt: null } });
    expect((await act(otherHost, 'check-in')).status).toBe(404);
    expect((await act(guest, 'check-in')).status).toBe(403);
    expect((await act(host, 'check-out')).status).toBe(400);
    expect((await act(host, 'check-in')).body.data.booking.status).toBe('checked_in');
    expect((await act(host, 'check-out')).body.data.booking.status).toBe('completed');

    const mine = await api().get(`${API}/host/bookings`).set(auth(host));
    expect(mine.body.data.bookings.map((b: { id: string }) => b.id)).toContain(id);
    const theirs = await api().get(`${API}/host/bookings`).set(auth(otherHost));
    expect(theirs.body.data.bookings.map((b: { id: string }) => b.id)).not.toContain(id);
  });
});
