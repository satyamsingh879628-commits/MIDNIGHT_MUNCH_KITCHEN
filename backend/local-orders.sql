CREATE TABLE IF NOT EXISTS public.munch_local_orders (id uuid PRIMARY KEY, items jsonb NOT NULL, amount integer NOT NULL CHECK(amount>0), details jsonb NOT NULL, status text NOT NULL DEFAULT 'pending', payment_status text NOT NULL DEFAULT 'unverified', created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.munch_local_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.munch_local_orders FROM PUBLIC, anon, authenticated;
