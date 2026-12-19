import { prisma } from '../../src/lib/prisma';
import {
  API, api, auth, startTestApp, stopTestApp, registerUser, staffUser, createListing, stay, holdBody, TestUser,
} from '../helpers';

let host: TestUser;
let otherHost: TestUser;

beforeAll(async () => {
  await startTestApp();
  host = await registerUser('provider');
  otherHost = await registerUser('provider');
});
afterAll(stopTestApp);

const newProperty = {
  name: 'Pending Pods', description: 'Quiet nap pods near the station.', type: 'nap_pod',
  location: { coordinates: [77.2, 28.6], address: '2 Station Rd', city: 'Delhi', state: 'DL', country: 'India' },
  amenities: ['wifi', 'locker'],
  images: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
  contact: { phone: '+910000000001', email: 'pods@test.local' },
  priceRange: { min: 200, max: 400 },
  operatingHours: { open: '06:00', close: '23:00' },
};

describe('property management and approval', () => {
  it('creates pending listings that stay hidden until an admin approves them', async () => {
    const created = await api().post(`${API}/properties`).set(auth(host)).send(newProperty);
    expect(created.status).toBe(201);
    const p = created.body.data.property;
    expect(p).toMatchObject({ status: 'pending', amenities: ['locker', 'wifi'], images: newProperty.images, priceRange: { min: 200, max: 400 } });
    expect(p.operatingHours).toMatchObject({ open: '06:00', close: '23:00', is24Hours: false });
    expect((await api().get(`${API}/properties/${p.slug}`)).status).toBe(404);

    const admin = await staffUser('admin');
    expect((await api().patch(`${API}/admin/properties/${p.id}/approve`).set(auth(host))).status).toBe(403);
    const approved = await api().patch(`${API}/admin/properties/${p.id}/approve`).set(auth(admin));
    expect(approved.body.data.property.status).toBe('active');
    expect((await api().get(`${API}/properties/${p.slug}`)).status).toBe(200);

    const audit = await api().get(`${API}/admin/audit`).query({ resourceId: p.id }).set(auth(admin));
    expect(audit.body.data.entries[0].action).toBe('property.approve');
  });

  it('rejects unknown amenities and server-managed fields', async () => {
    expect((await api().post(`${API}/properties`).set(auth(host)).send({ ...newProperty, amenities: ['teleporter'] })).status).toBe(400);
    const { propertyId } = await createListing(host.id);
    expect((await api().patch(`${API}/properties/${propertyId}`).set(auth(host)).send({ ratingAverage: 5 })).status).toBe(422);
    expect((await api().patch(`${API}/properties/${propertyId}`).set(auth(host)).send({ status: 'active' })).status).toBe(422);
  });

  it("only the owner (or an admin) can update a property", async () => {
    const { propertyId } = await createListing(host.id);
    expect((await api().patch(`${API}/properties/${propertyId}`).set(auth(otherHost)).send({ name: 'Hijack' })).status).toBe(404);
    const ok = await api().patch(`${API}/properties/${propertyId}`).set(auth(host)).send({ name: 'Renamed', amenities: ['wifi'] });
    expect(ok.body.data.property).toMatchObject({ name: 'Renamed', amenities: ['wifi'] });
  });
});

describe('rooms, units and pricing rules', () => {
  it('creates room types with physical units; others cannot manage them', async () => {
    const { propertyId } = await createListing(host.id);
    const created = await api().post(`${API}/rooms`).set(auth(host)).send({
      propertyId, name: 'Twin', type: 'standard', capacity: { adults: 2 }, basePrice: 450,
      units: [{ roomNumber: '201' }, { roomNumber: '202' }],
    });
    expect(created.status).toBe(201);
    expect(created.body.data.room).toMatchObject({ name: 'Twin', basePrice: 450, basePricePaise: 45000, unitCount: 2 });
    const roomId = created.body.data.room.id;

    expect((await api().post(`${API}/rooms/${roomId}/units`).set(auth(otherHost)).send({ roomNumber: '999' })).status).toBe(404);
    expect((await api().post(`${API}/rooms/${roomId}/units`).set(auth(host)).send({ roomNumber: '203' })).status).toBe(201);
    expect((await api().post(`${API}/rooms/${roomId}/units`).set(auth(host)).send({ roomNumber: '203' })).status).toBe(409);
  });

  it('pricing rules change the server quote', async () => {
    const listing = await createListing(host.id, { price: 1000 });
    const rule = await api().post(`${API}/rooms/${listing.roomTypeId}/pricing-rules`).set(auth(host))
      .send({ name: 'Flat promo', hourlyPrice: 500, priority: 5 });
    expect(rule.status).toBe(201);
    const quote = await api().post(`${API}/bookings/quote`).send(holdBody(listing, stay(3, 2)));
    expect(quote.body.data.pricing.subtotalPaise).toBe(100000); // 2 × ₹500

    const bad = await api().post(`${API}/rooms/${listing.roomTypeId}/pricing-rules`).set(auth(host))
      .send({ name: 'Broken', hourlyPrice: 1, startMinute: 600 });
    expect(bad.status).toBe(422);
  });
});

describe('search', () => {
  it('filters by city (case-insensitive), amenities, price and distance', async () => {
    const near = await createListing(host.id);
    await prisma.property.update({
      where: { id: near.propertyId },
      data: { city: 'Goa', latitude: 15.4909, longitude: 73.8278, priceMinPaise: 30000, priceMaxPaise: 60000, amenities: { create: [{ amenity: { connect: { code: 'pool' } } }] } },
    });
    const far = await createListing(host.id);
    await prisma.property.update({ where: { id: far.propertyId }, data: { city: 'Goa', latitude: 15.9, longitude: 74.2 } });

    const byCity = await api().get(`${API}/search`).query({ city: 'goa' });
    expect(byCity.body.data.pagination.total).toBe(2);
    const byAmenity = await api().get(`${API}/search`).query({ city: 'GOA', amenities: 'pool' });
    expect(byAmenity.body.data.properties.map((p: { id: string }) => p.id)).toEqual([near.propertyId]);
    const nearby = await api().get(`${API}/search`).query({ lat: 15.49, lng: 73.83, radius: 5 });
    expect(nearby.body.data.properties.map((p: { id: string }) => p.id)).toEqual([near.propertyId]);
    expect(nearby.body.data.properties[0].distance).toBeLessThan(1000);
    const injection = await api().get(`${API}/search`).query({ q: '.*(' });
    expect(injection.status).toBe(200);
  });
});
