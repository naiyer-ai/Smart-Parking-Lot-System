BEGIN;
CREATE TABLE tariff (
 kind text PRIMARY KEY,
 min_size smallint NOT NULL CHECK(min_size BETWEEN 1 AND 3),
 hourly_paise integer NOT NULL CHECK(hourly_paise>=0)
);
CREATE TABLE vehicle (
 plate text PRIMARY KEY,
 kind text NOT NULL REFERENCES tariff
);
CREATE TABLE spot (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 floor_no integer NOT NULL,
 label text NOT NULL,
 capacity smallint NOT NULL CHECK(capacity BETWEEN 1 AND 3),
 UNIQUE(floor_no,label)
);
CREATE INDEX best_fit ON spot(capacity,floor_no,id);
CREATE TABLE ticket (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 plate text NOT NULL REFERENCES vehicle,
 spot_id integer NOT NULL REFERENCES spot,
 hourly_paise integer NOT NULL CHECK(hourly_paise>=0),
 entered_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 exited_at timestamptz(3),
 fee_paise bigint,
 CHECK ((exited_at IS NULL) = (fee_paise IS NULL)),
 CHECK (exited_at >= entered_at AND fee_paise >= 0)
);
CREATE UNIQUE INDEX active_vehicle ON ticket(plate) WHERE exited_at IS NULL;
CREATE UNIQUE INDEX active_spot ON ticket(spot_id) WHERE exited_at IS NULL;
CREATE VIEW availability AS
 SELECT floor_no,capacity,count(*)::int AS total,
 count(*) FILTER(WHERE t.id IS NULL)::int AS free
 FROM spot s LEFT JOIN ticket t ON s.id=t.spot_id AND exited_at IS NULL
 GROUP BY floor_no,capacity;
COMMIT;
