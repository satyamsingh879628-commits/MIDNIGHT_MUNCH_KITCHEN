CREATE TABLE IF NOT EXISTS munch_orders (
 id uuid PRIMARY KEY, items jsonb NOT NULL, amount integer NOT NULL CHECK(amount > 0),
 qr_id text UNIQUE, qr_url text, payment_id text UNIQUE, status text NOT NULL DEFAULT 'creating',
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE munch_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON munch_orders FROM PUBLIC;
