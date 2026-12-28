const { Pool } = require("@neondatabase/serverless");

const MAX_CAPACITY = Object.freeze({
  hall: 4,
  fourBed: 1,
  eightBed: 8,
  cooler: 1,
  ac: 1,
  twoBhk: 1,
});

// Keep half of dorm capacity saleable online by default; staff can tune each date.
const DEFAULT_CAPACITY = Object.freeze({
  hall: 2,
  fourBed: 1,
  eightBed: 4,
  cooler: 1,
  ac: 1,
  twoBhk: 1,
});

let schemaReady;

function getPool() {
  if (!process.env.DATABASE_URL) throw new Error("Booking database is not configured.");
  return new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
}

async function ensureSchema(database = getPool()) {
  if (!schemaReady) {
    schemaReady = (async () => {
      const db = database;
      const statements = [
        `CREATE TABLE IF NOT EXISTS awara_inventory (
          stay_date date NOT NULL,
          stay_type text NOT NULL CHECK (stay_type IN ('hall','fourBed','eightBed','cooler','ac','twoBhk')),
          capacity integer NOT NULL CHECK (capacity >= 0),
          blocked integer NOT NULL DEFAULT 0 CHECK (blocked >= 0),
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (stay_date, stay_type)
        )`,
        `CREATE TABLE IF NOT EXISTS awara_bookings (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          reference text NOT NULL UNIQUE,
          stay_type text NOT NULL CHECK (stay_type IN ('hall','fourBed','eightBed','cooler','ac','twoBhk')),
          check_in date NOT NULL,
          check_out date NOT NULL,
          quantity integer NOT NULL CHECK (quantity > 0),
          guest_count integer NOT NULL CHECK (guest_count > 0 AND guest_count <= 8),
          guest_name text NOT NULL,
          guest_email text NOT NULL DEFAULT '',
          payer_country text NOT NULL DEFAULT 'INT',
          phone text NOT NULL,
          note text NOT NULL DEFAULT '',
          source text NOT NULL DEFAULT 'website' CHECK (source IN ('website','offline','whatsapp','booking.com','makemytrip','goibibo','agoda','hostelworld','other')),
          status text NOT NULL CHECK (status IN ('awaiting_staff','pending_payment','confirmed','cancelled','expired')),
          amount_inr numeric(10,2) NOT NULL CHECK (amount_inr >= 0),
          amount_usd numeric(10,2),
          fx_rate numeric(12,6),
          fx_checked_at timestamptz,
          payment_provider text,
          payment_method text,
          payment_order_id text UNIQUE,
          payment_capture_id text,
          expires_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(),
          CHECK (check_out > check_in)
        )`,
        "ALTER TABLE awara_bookings DROP CONSTRAINT IF EXISTS awara_bookings_source_check", "ALTER TABLE awara_bookings ADD CONSTRAINT awara_bookings_source_check CHECK (source IN ('website','offline','whatsapp','booking.com','makemytrip','goibibo','agoda','hostelworld','other'))", "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS discount_inr numeric(10,2) NOT NULL DEFAULT 0 CHECK (discount_inr >= 0)", "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS guest_email text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS payer_country text NOT NULL DEFAULT 'INT'",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS payment_method text",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS stay_status text NOT NULL DEFAULT 'booked' CHECK (stay_status IN ('booked','checked_in','checked_out'))",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS id_type text",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS id_verified_at timestamptz",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS checked_in_at timestamptz",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS checked_out_at timestamptz",
        `CREATE TABLE IF NOT EXISTS awara_booking_ids (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          booking_reference text NOT NULL,
          file_name text NOT NULL,
          mime_type text NOT NULL,
          image_data text NOT NULL,
          uploaded_at timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE TABLE IF NOT EXISTS awara_payments (
          id bigserial PRIMARY KEY,
          booking_id uuid NOT NULL REFERENCES awara_bookings(id),
          receipt_number text NOT NULL UNIQUE,
          amount_inr numeric(10,2) NOT NULL CHECK (amount_inr > 0),
          method text NOT NULL CHECK (method IN ('cash','card','upi','ota','paypal','payu','other')),
          kind text NOT NULL CHECK (kind IN ('advance','partial','full','refund')),
          provider_reference text UNIQUE,
          note text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT now()
        )`,
        "CREATE SEQUENCE IF NOT EXISTS awara_receipt_sequence START 1",
        "ALTER TABLE awara_payments ADD COLUMN IF NOT EXISTS provider_reference text UNIQUE",
        "ALTER TABLE awara_payments ADD COLUMN IF NOT EXISTS receipt_email_sent_at timestamptz",
        "CREATE INDEX IF NOT EXISTS awara_payments_booking_idx ON awara_payments(booking_id, created_at)",
        "CREATE INDEX IF NOT EXISTS awara_bookings_dates_idx ON awara_bookings(check_in, check_out)",
        "CREATE INDEX IF NOT EXISTS awara_bookings_status_idx ON awara_bookings(status, expires_at)",
      ];
      statements.push(`CREATE TABLE IF NOT EXISTS awara_guests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text UNIQUE NOT NULL, name text, email text, date_of_birth date, id_photo_reference text, first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(), total_stays integer NOT NULL DEFAULT 0, birthday_wished_year integer, promo_opt_in boolean NOT NULL DEFAULT false)`);
      statements.push(
        "ALTER TABLE awara_guests ALTER COLUMN promo_opt_in SET DEFAULT false",
        "ALTER TABLE awara_guests ADD COLUMN IF NOT EXISTS promo_opt_in_explicit boolean NOT NULL DEFAULT false",
        "ALTER TABLE awara_guests ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_guests ADD COLUMN IF NOT EXISTS city text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS guest_address text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS guest_city text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS guest_state text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS guest_pin text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS emergency_name text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS emergency_phone text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS id_number_last4 text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS bed_number text NOT NULL DEFAULT ''",
        "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS refund_due_inr numeric(10,2) NOT NULL DEFAULT 0", "ALTER TABLE awara_bookings ADD COLUMN IF NOT EXISTS cancelled_at timestamptz",
        `DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='awara_bookings'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%source%IN%' LOOP EXECUTE 'ALTER TABLE awara_bookings DROP CONSTRAINT ' || quote_ident(c.conname); END LOOP; ALTER TABLE awara_bookings ADD CONSTRAINT awara_bookings_source_check CHECK (source IN ('website','offline','whatsapp','booking.com','makemytrip','goibibo','agoda','hostelworld','other')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ DECLARE c record; BEGIN FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='awara_payments'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%kind%IN%' LOOP EXECUTE 'ALTER TABLE awara_payments DROP CONSTRAINT ' || quote_ident(c.conname); END LOOP; ALTER TABLE awara_payments ADD CONSTRAINT awara_payments_kind_check CHECK (kind IN ('advance','partial','full','refund')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        "DELETE FROM awara_booking_ids a USING awara_booking_ids b WHERE a.booking_reference=b.booking_reference AND (a.uploaded_at<b.uploaded_at OR (a.uploaded_at=b.uploaded_at AND a.id<b.id))",
        "CREATE UNIQUE INDEX IF NOT EXISTS awara_booking_ids_reference_uidx ON awara_booking_ids(booking_reference)",
        `CREATE TABLE IF NOT EXISTS awara_audit_log (id bigserial PRIMARY KEY, actor_role text NOT NULL DEFAULT 'staff', action text NOT NULL, booking_reference text, detail text NOT NULL DEFAULT '', ip_hash text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`,
        `CREATE TABLE IF NOT EXISTS awara_auth_attempts (id bigserial PRIMARY KEY, ip_hash text NOT NULL, success boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())`,
        "CREATE INDEX IF NOT EXISTS awara_auth_attempts_idx ON awara_auth_attempts(ip_hash, created_at)",
        `CREATE TABLE IF NOT EXISTS awara_booking_attempts (id bigserial PRIMARY KEY, ip_hash text NOT NULL DEFAULT '', contact_hash text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`,
        "CREATE INDEX IF NOT EXISTS awara_booking_attempts_idx ON awara_booking_attempts(ip_hash, contact_hash, created_at)"
      );
      for (const statement of statements) { try { await db.query(statement); } catch (e) { if (!['42710','42P07','42701'].includes(e.code)) throw e; } }
    })().catch((error) => {
      schemaReady = undefined;
      throw error;
    });
  }
  return schemaReady;
}

function isoDays(checkIn, checkOut) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn || "") || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut || "")) return [];
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || new Date(start).toISOString().slice(0, 10) !== checkIn || new Date(end).toISOString().slice(0, 10) !== checkOut || end <= start || end - start > 90 * 86400000) return [];
  const days = [];
  for (let time = start; time < end; time += 86400000) days.push(new Date(time).toISOString().slice(0, 10));
  return days;
}

async function availabilityForDay(client, stayDate, stayType) {
  return (await availabilityForDays(client, [stayDate], stayType))[0];
}

async function availabilityForDays(client, days, stayType) {
  if (!days.length) return [];
  const result = await client.query(
    `WITH requested AS (SELECT unnest($1::date[]) AS stay_date)
     SELECT requested.stay_date::text AS date,
            COALESCE(i.capacity,$3::int) AS capacity,
            COALESCE(i.blocked,0)::int AS blocked,
            COALESCE(b.quantity,0)::int AS booked, COALESCE(b.confirmed_quantity,0)::int AS confirmed_booked,
            GREATEST(0,COALESCE(i.capacity,$3::int)-COALESCE(i.blocked,0)-COALESCE(b.quantity,0))::int AS remaining
       FROM requested
       LEFT JOIN awara_inventory i ON i.stay_date=requested.stay_date AND i.stay_type=$2
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(quantity),0)::int AS quantity, COALESCE(SUM(quantity) FILTER (WHERE status='confirmed'),0)::int AS confirmed_quantity
           FROM awara_bookings
          WHERE status IN ('awaiting_staff','pending_payment','confirmed')
            AND (expires_at IS NULL OR expires_at > now())
            AND check_in <= requested.stay_date AND check_out > requested.stay_date
            AND (stay_type=$2 OR ($2='twoBhk' AND stay_type IN ('cooler','ac')) OR ($2 IN ('cooler','ac') AND stay_type='twoBhk'))
       ) b ON true
      ORDER BY requested.stay_date`,
    [days, stayType, DEFAULT_CAPACITY[stayType]],
  );
  let rows = result.rows;
  if (stayType === "twoBhk") {
    const rooms = await client.query(
      `SELECT requested.stay_date::text AS date, i.stay_type,
              COALESCE(i.capacity,1)::int AS capacity, COALESCE(i.blocked,0)::int AS blocked
         FROM (SELECT unnest($1::date[]) AS stay_date) requested
         CROSS JOIN (VALUES ('cooler'::text),('ac'::text)) types(stay_type)
         LEFT JOIN awara_inventory i ON i.stay_date=requested.stay_date AND i.stay_type=types.stay_type`,
      [days],
    );
    const openRooms = new Map();
    for (const room of rooms.rows) {
      const isOpen = Number(room.capacity) - Number(room.blocked) > 0;
      openRooms.set(room.date, (openRooms.get(room.date) ?? true) && isOpen);
    }
    rows = rows.map((row) => openRooms.get(row.date) ? row : { ...row, remaining: 0 });
  }
  return rows.map((row) => ({ ...row, confirmed_booked: Number(row.confirmed_booked || 0), physical_capacity: MAX_CAPACITY[stayType], physical_available: Math.max(0, MAX_CAPACITY[stayType] - Number(row.confirmed_booked || 0)) }));
}

module.exports = { DEFAULT_CAPACITY, MAX_CAPACITY, availabilityForDay, availabilityForDays, ensureSchema, getPool, isoDays };
