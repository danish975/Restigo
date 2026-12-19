# MongoDB → PostgreSQL migration: model mapping

Audit of the Mongoose backend (26 files used `mongoose`) and how each model maps to the Prisma/PostgreSQL schema in `backend/prisma/schema.prisma`. Dev data was not migrated; the database is recreated by `prisma migrate` and `prisma db seed`.

## Model mapping

| Mongoose model (file) | PostgreSQL table(s) | Relationships / notes |
|---|---|---|
| `User` (auth.model) | `users` | Roles `user` (customer), `provider` (host), `admin`, `support`. `password` → `password_hash` (Argon2id). |
| `User.refreshTokens[]` (embedded) | `refresh_tokens` | Belongs to user. Stored as SHA-256 hashes; rotation marks `revoked_at`. |
| `User.otp` (embedded) | `auth_tokens` | Belongs to user. Hashed one-time tokens for email/phone verification and password reset. |
| `User.preferences` (embedded) | `users.preferences` (JSONB) | Free-form UI preferences; JSON is appropriate. |
| `Property` | `properties` | Belongs to host (`host_id → users`). Policies, contact, operating hours and location are 1:1 attributes, so they're columns, not tables. Lat/lng columns replace the GeoJSON point. |
| `Property.images[]` | `property_images` | Belongs to property, ordered by `position`. |
| `Property.amenities[]` (string enum) | `amenities`, `property_amenities` | Many-to-many. |
| `Room` | `room_types` | Belongs to property. What guests choose and pay for (`base_price_paise` per hour). |
| `Room.roomNumber` | `room_units` | Belongs to room type. The physical room a booking occupies. |
| `InventorySlot` | *(removed)* | Availability is computed from operating hours, bookings and blocks instead of pre-generated hourly documents. |
| `InventorySlot.dynamicPrice` | `pricing_rules` | Belongs to room type: weekday/date/time-of-day hourly prices with priority. |
| `InventorySlot.status = blocked` | `availability_blocks` | Belongs to room unit; host-created maintenance/closure periods. |
| `ReservationHold` | *(removed)* | The booking row in status `held` is the hold; `hold_expires_at` on `bookings`. |
| `Booking` | `bookings` | Belongs to customer, property, room type and **room unit**. `[starts_at, occupied_until)` range protected by a GiST exclusion constraint. |
| `Booking.pricing.items[]` | `booking_price_items` | Belongs to booking; immutable price snapshot in paise. Totals stay on `bookings` with a CHECK constraint. |
| `Payment` | `payments` | Belongs to booking and user. Razorpay order/payment ids unique. |
| `Refund` | `refunds` | Belongs to payment, booking and user. One per idempotency key. |
| `WebhookEvent` | `webhook_events` | Unique `(provider, event_id)` deduplicates retries. Payload is JSONB. |
| `Review` | `reviews` | Belongs to customer, property and booking (one per booking). |
| `Notification` | `notifications` | Belongs to user. Now persisted when a notification is sent. |
| `AuditLog` | `audit_logs` | Optional actor; `resource_id` is text so it can reference any table. |

Listed in the request but **not present in the codebase**, so not created: `Coupon`, `Favorite`, host accounts / transfers / settlements, Cloudinary uploads (images are URL strings).

## Key decisions

- **UUID primary keys**, `gen_random_uuid()` defaults.
- **Money** is integer paise everywhere (`*_paise` columns, CHECK ≥ 0, totals checked).
- **Time**: all instants are `timestamptz` in UTC; each property keeps its IANA `timezone` for display and for interpreting operating hours and pricing rules.
- **Enum values keep the existing API strings** (`held`, `pending_payment`, `provider`, …) so the frontend contract doesn't change.
- **Overlap protection** (plan §5.3): `btree_gist` + `EXCLUDE USING gist (room_unit_id WITH =, tstzrange(starts_at, occupied_until, '[)') WITH &&) WHERE status IN ('held','pending_payment','confirmed','checked_in')`. Half-open ranges let a stay start exactly when the previous one ends. `occupied_until = ends_at + turnover` supports cleaning buffers (default 0).
- **Blocks vs bookings** live in different tables, so a single exclusion constraint can't cover both. Hold creation and block creation both `SELECT … FOR UPDATE` the room unit rows first, then check the other table, so they serialize per unit. Blocks also have their own exclusion constraint.
- **Expired holds**: inside the hold transaction, lapsed holds on the locked units are moved to `expired` before allocation, so correctness never waits for the BullMQ worker.
- **Deletes**: users, properties and room types/units with bookings are `RESTRICT`; child rows that only describe the parent (images, amenities links, price items, tokens) `CASCADE`.
