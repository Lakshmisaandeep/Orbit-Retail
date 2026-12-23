-- Orbit Retail Support — Supabase PostgreSQL Schema
-- Run this entire script once in your Supabase Dashboard: SQL Editor -> New query -> Run.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. User profiles (linked 1:1 to Supabase Auth users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 100),
  email TEXT NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 3 AND 150),
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'agent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Support tickets
CREATE TABLE IF NOT EXISTS public.tickets (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL CHECK (char_length(customer_name) BETWEEN 1 AND 100),
  customer_email TEXT NOT NULL CHECK (char_length(customer_email) BETWEEN 3 AND 150),
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 120),
  order_number TEXT NOT NULL DEFAULT '' CHECK (char_length(order_number) <= 60),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Replied', 'Resolved')),
  priority TEXT NOT NULL DEFAULT 'Low' CHECK (priority IN ('Urgent', 'High', 'Medium', 'Low')),
  category TEXT NOT NULL DEFAULT 'General Enquiry' CHECK (category IN (
    'Account Security',
    'Product Safety',
    'Payment',
    'Refund',
    'Delivery',
    'Product Support',
    'Warranty',
    'Positive Feedback',
    'General Enquiry'
  )),
  priority_source TEXT NOT NULL DEFAULT 'ai' CHECK (priority_source IN ('ai', 'rule', 'manual')),
  priority_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  first_response_at TIMESTAMPTZ NULL
);

-- Safe idempotent migration for existing databases
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General Enquiry';

ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_priority_source_check;
ALTER TABLE public.tickets
  ADD CONSTRAINT tickets_priority_source_check CHECK (priority_source IN ('ai', 'rule', 'manual'));

-- 3. Ticket conversation replies
CREATE TABLE IF NOT EXISTS public.ticket_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id TEXT NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  author_role TEXT NOT NULL CHECK (author_role IN ('customer', 'agent')),
  author_name TEXT NOT NULL CHECK (char_length(author_name) BETWEEN 1 AND 100),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Audit events for ticket creation, status changes, and priority overrides
CREATE TABLE IF NOT EXISTS public.ticket_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id TEXT NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  actor_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'Priority Rule',
  event_type TEXT NOT NULL CHECK (event_type IN ('created', 'priority_changed', 'status_changed')),
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast per-user history and agent queue triage (~4,000+ tickets/week)
CREATE INDEX IF NOT EXISTS idx_tickets_user_updated
  ON public.tickets (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_tickets_queue
  ON public.tickets (status, priority, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_ticket_replies_ticket_created
  ON public.ticket_replies (ticket_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_ticket_events_ticket_created
  ON public.ticket_events (ticket_id, created_at ASC);

-- Updated-at maintenance trigger
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_tickets_updated_at ON public.tickets;
CREATE TRIGGER trg_tickets_updated_at
  BEFORE UPDATE ON public.tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_updated_at();

-- Automatically provision a customer profile when a user signs up via Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  v_name := COALESCE(
    NULLIF(TRIM(NEW.raw_user_meta_data ->> 'full_name'), ''),
    SPLIT_PART(COALESCE(NEW.email, 'Customer'), '@', 1),
    'Customer'
  );

  INSERT INTO public.profiles (id, full_name, email, role)
  VALUES (NEW.id, LEFT(v_name, 100), LOWER(NEW.email), 'customer')
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Role helper function (avoids recursive RLS lookups on public.profiles)
CREATE OR REPLACE FUNCTION public.is_agent()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'agent'
  );
$$;

-- Enable Row Level Security on every table
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_events ENABLE ROW LEVEL SECURITY;

-- Profiles policies
DROP POLICY IF EXISTS profiles_select_own_or_agent ON public.profiles;
CREATE POLICY profiles_select_own_or_agent
  ON public.profiles FOR SELECT
  USING (auth.uid() = id OR public.is_agent());

DROP POLICY IF EXISTS profiles_update_own_name ON public.profiles;
CREATE POLICY profiles_update_own_name
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
  );

-- Tickets policies (customers only see and create their own; agents see and update all)
DROP POLICY IF EXISTS tickets_select_own_or_agent ON public.tickets;
CREATE POLICY tickets_select_own_or_agent
  ON public.tickets FOR SELECT
  USING (user_id = auth.uid() OR public.is_agent());

DROP POLICY IF EXISTS tickets_insert_own ON public.tickets;
CREATE POLICY tickets_insert_own
  ON public.tickets FOR INSERT
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS tickets_update_agent ON public.tickets;
CREATE POLICY tickets_update_agent
  ON public.tickets FOR UPDATE
  USING (public.is_agent())
  WITH CHECK (public.is_agent());

-- Ticket replies policies
DROP POLICY IF EXISTS replies_select_own_or_agent ON public.ticket_replies;
CREATE POLICY replies_select_own_or_agent
  ON public.ticket_replies FOR SELECT
  USING (
    public.is_agent()
    OR EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_replies.ticket_id
        AND t.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS replies_insert_own_or_agent ON public.ticket_replies;
CREATE POLICY replies_insert_own_or_agent
  ON public.ticket_replies FOR INSERT
  WITH CHECK (
    author_id = auth.uid()
    AND (
      (public.is_agent() AND author_role = 'agent')
      OR (
        author_role = 'customer'
        AND EXISTS (
          SELECT 1 FROM public.tickets t
          WHERE t.id = ticket_replies.ticket_id
            AND t.user_id = auth.uid()
        )
      )
    )
  );

-- Ticket events policies
DROP POLICY IF EXISTS events_select_own_or_agent ON public.ticket_events;
CREATE POLICY events_select_own_or_agent
  ON public.ticket_events FOR SELECT
  USING (
    public.is_agent()
    OR EXISTS (
      SELECT 1 FROM public.tickets t
      WHERE t.id = ticket_events.ticket_id
        AND t.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS events_insert_agent ON public.ticket_events;
CREATE POLICY events_insert_agent
  ON public.ticket_events FOR INSERT
  WITH CHECK (public.is_agent());

-- Explicit grants (required on Supabase projects where default privileges are restricted)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON TABLE
  public.profiles,
  public.tickets,
  public.ticket_replies,
  public.ticket_events
TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.profiles,
  public.tickets,
  public.ticket_replies,
  public.ticket_events
TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_agent() TO authenticated, service_role;

-- To promote an account to Support Agent after they sign up, run:
-- UPDATE public.profiles SET role = 'agent' WHERE email = 'agent@orbitretail.com';
