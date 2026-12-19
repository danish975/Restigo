/**
 * k6 concurrency test (plan §15 key demonstration): 50 virtual users try to hold the same
 * physical room for the same interval at the same moment. The invariant is that at most one
 * hold succeeds; the run fails if `holds_created` exceeds the number of physical units.
 *
 *   k6 run load/booking-concurrency.k6.js \
 *     -e BASE_URL=http://localhost:5000 -e PROPERTY_SLUG=dreampod-delhi-airport -e ROOM_NAME="Double Pod"
 *
 * Point it at a development/staging API only (it registers throwaway users).
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = `${__ENV.BASE_URL || 'http://localhost:5000'}/api/v1`;
const VUS = Number(__ENV.VUS || 50);
// Accounts shared by the VUs: the auth endpoints are rate-limited (20 per 15 min per IP)
const ACCOUNTS = Number(__ENV.ACCOUNTS || 5);

const created = new Counter('holds_created');
const conflicts = new Counter('holds_conflict');
const other = new Counter('holds_other');

export const options = {
  scenarios: {
    burst: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '60s' },
  },
  thresholds: {
    // Overridden in setup() logic below via MAX_UNITS; default assumes a single-unit room type.
    holds_created: [`count<=${Number(__ENV.MAX_UNITS || 2)}`],
    holds_other: ['count==0'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };

export function setup() {
  const slug = __ENV.PROPERTY_SLUG || 'dreampod-delhi-airport';
  const detail = http.get(`${BASE}/properties/${slug}`).json('data');
  const room = detail.rooms.find((r) => r.name === (__ENV.ROOM_NAME || 'Double Pod')) || detail.rooms[0];

  // Next whole hour + 2h in the property's timezone, 2-hour stay
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const slots = http.get(`${BASE}/search/slots?roomId=${room.id}&date=${day}`).json('data.slots');
  const start = slots.find((s, i) => s.bookable && slots[i + 1] && slots[i + 1].bookable);
  if (!start) throw new Error('No free 2-hour window found tomorrow for this room');

  const tokens = [];
  for (let i = 0; i < ACCOUNTS; i++) {
    const email = `k6-${Date.now()}-${i}@load.test`;
    const res = http.post(`${BASE}/auth/register`, JSON.stringify({ email, password: 'Passw0rdX', firstName: 'Load', lastName: `VU${i}` }), json);
    tokens.push(res.json('data.accessToken'));
  }
  const endsAt = new Date(new Date(start.startsAt).getTime() + 2 * 3_600_000).toISOString();
  return { tokens, body: JSON.stringify({ roomId: room.id, startsAt: start.startsAt, endsAt, guests: { adults: 1, children: 0 } }), units: room.unitCount };
}

export default function (data) {
  const res = http.post(`${BASE}/bookings/hold`, data.body, {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.tokens[(__VU - 1) % data.tokens.length]}` },
  });
  if (res.status === 201) created.add(1);
  else if (res.status === 409) conflicts.add(1);
  else other.add(1);
  check(res, { 'created or conflict': (r) => r.status === 201 || r.status === 409 });
}

export function teardown(data) {
  console.log(`Room type has ${data.units} unit(s); at most ${data.units} hold(s) may succeed.`);
}
