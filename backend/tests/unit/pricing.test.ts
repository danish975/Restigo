import { pricingService, StayContext } from '../../src/modules/pricing/pricing.service';
import { applyBps, rupeesToPaise } from '../../src/core/utils/money';
import { zonedDateString, zonedTimeString, zonedToUtc, zonedDayRange, addDays } from '../../src/core/utils/time';

describe('money (integer paise)', () => {
  it('converts rupees to paise without float drift', () => {
    expect(rupeesToPaise(999.5)).toBe(99950);
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30);
  });
  it('applies basis points with half-up rounding', () => {
    expect(applyBps(99950, 1800)).toBe(17991);
    expect(applyBps(5, 1800)).toBe(1);
    expect(() => applyBps(10.5, 1800)).toThrow();
  });
});

describe('timezone helpers', () => {
  it('interprets wall-clock time in the property timezone and stores UTC', () => {
    expect(zonedToUtc('2026-12-01', '10:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-01T04:30:00.000Z');
    expect(zonedToUtc('2026-12-01', '24:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-01T18:30:00.000Z');
  });
  it('handles daylight-saving offsets', () => {
    expect(zonedToUtc('2026-07-01', '09:00', 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedToUtc('2026-12-01', '09:00', 'America/New_York').toISOString()).toBe('2026-12-01T14:00:00.000Z');
  });
  it('round-trips dates and times', () => {
    const instant = zonedToUtc('2026-12-31', '23:30', 'Asia/Kolkata');
    expect(zonedDateString(instant, 'Asia/Kolkata')).toBe('2026-12-31');
    expect(zonedTimeString(instant, 'Asia/Kolkata')).toBe('23:30');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    const day = zonedDayRange('2026-12-01', 'Asia/Kolkata');
    expect(day.end.getTime() - day.start.getTime()).toBe(24 * 3_600_000);
  });
});

/** Minimal room-type context: base ₹1000/h, IST. 2026-12-05 is a Saturday. */
const ctx = (rules: Array<Partial<StayContext['pricingRules'][number]>> = []): StayContext => ({
  id: 'room', name: 'Deluxe', basePricePaise: 100000, currency: 'INR', isActive: true,
  capacityAdults: 2, capacityChildren: 0,
  property: {
    timezone: 'Asia/Kolkata', status: 'active', minBookingHours: 1, maxBookingHours: 24, turnoverMinutes: 30,
    is24Hours: false, openMinute: 6 * 60, closeMinute: 22 * 60, closedDays: [1],
  },
  pricingRules: rules.map((r, i) => ({
    id: `r${i}`, name: `rule${i}`, daysOfWeek: [], validFrom: null, validTo: null, startMinute: null, endMinute: null,
    hourlyPricePaise: 0, priority: 0, isActive: true, ...r,
  })),
} as unknown as StayContext);

const ist = (date: string, time: string) => zonedToUtc(date, time, 'Asia/Kolkata');

describe('hourly pricing rules', () => {
  it('uses the base price when no rule matches', () => {
    expect(pricingService.hourlyPricePaise(ctx(), ist('2026-12-03', '10:00'))).toBe(100000);
  });

  it('matches day-of-week, date range and time-of-day in the property timezone; highest priority wins', () => {
    const c = ctx([
      { name: 'weekend', daysOfWeek: [0, 6], hourlyPricePaise: 120000, priority: 10 },
      { name: 'evening', startMinute: 18 * 60, endMinute: 22 * 60, hourlyPricePaise: 90000, priority: 20 },
      { name: 'festival', validFrom: new Date('2026-12-24T00:00:00Z'), validTo: new Date('2026-12-26T00:00:00Z'), hourlyPricePaise: 150000, priority: 30 },
    ]);
    expect(pricingService.hourlyPricePaise(c, ist('2026-12-05', '10:00'))).toBe(120000); // Saturday
    expect(pricingService.hourlyPricePaise(c, ist('2026-12-05', '19:00'))).toBe(90000);  // evening beats weekend
    expect(pricingService.hourlyPricePaise(c, ist('2026-12-25', '19:00'))).toBe(150000); // festival beats all
    expect(pricingService.hourlyPricePaise(c, ist('2026-12-27', '10:00'))).toBe(120000); // Sunday, after festival
  });

  it('itemises runs at the same price and totals in paise', () => {
    const c = ctx([{ name: 'evening', startMinute: 18 * 60, endMinute: 22 * 60, hourlyPricePaise: 90050, priority: 1 }]);
    const snapshot = pricingService.buildSnapshot(c, ist('2026-12-03', '16:00'), 4);
    const rooms = snapshot.items.filter((i) => i.type === 'room');
    expect(rooms.map((r) => [r.quantity, r.unitAmountPaise])).toEqual([[2, 100000], [2, 90050]]);
    expect(rooms[0].description).toContain('16:00–18:00');
    expect(snapshot.subtotalPaise).toBe(380100);
    expect(snapshot.taxesPaise).toBe(applyBps(380100, 1800));
    expect(snapshot.totalPaise).toBe(snapshot.subtotalPaise + snapshot.taxesPaise);
  });
});

describe('stay validation', () => {
  const now = ist('2026-12-01', '09:00');
  const tryPrice = (start: string, end: string, date = '2026-12-03') =>
    () => pricingService.price(ctx(), { startsAt: ist(date, start), endsAt: ist(date, end), guests: { adults: 1, children: 0 } }, now);

  it('accepts a whole-hour stay inside opening hours and adds the turnover buffer', () => {
    const quote = tryPrice('10:00', '13:00')();
    expect(quote.totalDurationMinutes).toBe(180);
    expect(quote.occupiedUntil.getTime() - quote.endsAt.getTime()).toBe(30 * 60_000);
    expect(quote.checkIn).toEqual({ date: '2026-12-03', time: '10:00' });
  });

  it.each([
    ['10:30', '12:30', /on the hour/],
    ['10:00', '10:30', /whole hours/],
    ['21:00', '23:00', /opening hours/],
    ['05:00', '07:00', /opening hours/],
  ])('rejects %s–%s', (start, end, message) => {
    expect(tryPrice(start, end)).toThrow(message);
  });

  it('rejects closed days and stays in the past', () => {
    expect(tryPrice('10:00', '12:00', '2026-12-07')).toThrow(/closed/); // Monday
    expect(tryPrice('10:00', '12:00', '2026-11-30')).toThrow(/already started/);
  });
});

describe('cancellation policy', () => {
  const start = new Date('2026-12-10T10:00:00Z');
  const hoursBefore = (h: number) => new Date(start.getTime() - h * 3_600_000);
  it.each([
    ['flexible', 2, 100], ['flexible', 0.5, 0],
    ['moderate', 7, 100], ['moderate', 3, 50], ['moderate', 0.5, 0],
    ['strict', 30, 50], ['strict', 10, 0],
  ] as const)('%s, %sh before check-in → %s%%', (policy, hours, percent) => {
    const result = pricingService.cancellationRefund(policy, 100_001, start, hoursBefore(hours));
    expect(result.percent).toBe(percent);
    expect(result.refundPaise).toBe(Math.floor((100_001 * percent) / 100));
  });
});
