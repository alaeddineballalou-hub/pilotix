// The platform's tables (schema "platform"): the shops, their plans and payments, Pilotix staff, the e-mail → shop
// index used at login, settings and the journal. Applied before every shop's own migrations.
import type { Tenancy } from './tenancy';
import { GRANTS_SQL } from './shared';
import { PILOT_PLATFORM_SQL, RELEASE_SQL } from '../modules/pilotlearn';
import { EXAM_PLAN_SQL, EXAM_SQL, pilotixLessonsSql } from '../modules/pilotexamdata';
import { CASES_SQL } from '../modules/pilotcases';
import { AI_USAGE_SQL } from './aiusage';
import { CREDITS_SQL } from './credits';
import { SHIELDS_SQL } from './shields';
import { BILL_SQL } from './bill';
import { SPY_SEARCHES_SQL } from './spykey';
import { LAHJA_PLATFORM_SQL } from '../modules/lahja';
import { DARIJA_BOOK_SQL, DARIJA_DRAFT_SQL } from '../modules/darijabook';
import { VOCAB_COPIES_SQL, VOCAB_PLATFORM_SQL } from '../modules/vocab';
import { SOCIAL_CONFIRM_SQL, SOCIAL_DELETIONS_SQL, SOCIAL_HOOKS_SQL, SOCIAL_PART_SQL, SOCIAL_PICKED_SQL, SOCIAL_PLATFORM_SQL } from '../modules/social';

const P001 = `
CREATE SCHEMA IF NOT EXISTS platform;
CREATE SCHEMA IF NOT EXISTS ext;

-- pg_trgm (fast search) moves to "ext": every shop's schema reaches it through its search path. Its indexes keep
-- working (they point to the operator classes, not to their schema).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm' AND n.nspname <> 'ext') THEN
    ALTER EXTENSION pg_trgm SET SCHEMA ext;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE EXTENSION pg_trgm SCHEMA ext;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;
-- a session that does not choose (psql, the backup) sees the first shop and the extensions
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET search_path = public, ext', current_database());
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS platform.plans (
  id               serial PRIMARY KEY,
  code             text        NOT NULL UNIQUE,
  name             text        NOT NULL,
  price_month      integer     NOT NULL DEFAULT 0,
  price_year       integer,
  features         jsonb       NOT NULL DEFAULT '[]',
  max_users        integer,
  max_orders_month integer,
  description      text        NOT NULL DEFAULT '',
  public           boolean     NOT NULL DEFAULT true,
  active           boolean     NOT NULL DEFAULT true,
  sort             integer     NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.shops (
  id               serial PRIMARY KEY,
  slug             text        NOT NULL UNIQUE,
  name             text        NOT NULL,
  schema_name      text        NOT NULL UNIQUE,
  plan_id          integer REFERENCES platform.plans(id),
  status           text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  status_reason    text,
  trial_ends_at    timestamptz,
  paid_until       timestamptz,
  never_expires    boolean     NOT NULL DEFAULT false,
  is_demo          boolean     NOT NULL DEFAULT false,
  primary_shop     boolean     NOT NULL DEFAULT false,
  features_on      jsonb       NOT NULL DEFAULT '[]',
  features_off     jsonb       NOT NULL DEFAULT '[]',
  max_users        integer,
  owner_name       text,
  owner_email      text,
  owner_phone      text,
  city             text,
  notes            text        NOT NULL DEFAULT '',
  last_active_at   timestamptz,
  reset_at         timestamptz,
  created_by       integer,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS shops_one_primary ON platform.shops (primary_shop) WHERE primary_shop;

-- e-mail (lower case) → shop: the login page finds the shop of an account (kept by a trigger on each shop's profiles)
CREATE TABLE IF NOT EXISTS platform.logins (
  email   text    PRIMARY KEY,
  shop_id integer NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS logins_shop ON platform.logins (shop_id);

CREATE TABLE IF NOT EXISTS platform.payments (
  id          serial PRIMARY KEY,
  shop_id     integer     NOT NULL REFERENCES platform.shops(id),
  amount      integer     NOT NULL CHECK (amount >= 0),
  method      text        NOT NULL,
  reference   text,
  months      integer     NOT NULL CHECK (months BETWEEN 1 AND 60),
  plan_id     integer REFERENCES platform.plans(id),
  period_from timestamptz NOT NULL,
  period_to   timestamptz NOT NULL,
  paid_at     timestamptz NOT NULL DEFAULT now(),
  note        text,
  created_by  integer,
  created_at  timestamptz NOT NULL DEFAULT now(),
  void_at     timestamptz,
  void_by     integer,
  void_reason text
);
CREATE INDEX IF NOT EXISTS payments_shop ON platform.payments (shop_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS payments_paid ON platform.payments (paid_at DESC);

CREATE TABLE IF NOT EXISTS platform.staff (
  id            serial PRIMARY KEY,
  name          text        NOT NULL,
  email         text        NOT NULL UNIQUE,
  password_hash text        NOT NULL,
  role          text        NOT NULL DEFAULT 'support' CHECK (role IN ('owner', 'manager', 'support')),
  active        boolean     NOT NULL DEFAULT true,
  token_version integer     NOT NULL DEFAULT 0,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.settings (
  key        text PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.audit (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  staff_id   integer,
  staff_name text,
  shop_id    integer,
  action     text        NOT NULL,
  details    jsonb       NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS audit_at ON platform.audit (at DESC);
CREATE INDEX IF NOT EXISTS audit_shop ON platform.audit (shop_id, at DESC);

-- Keeps platform.logins in step with a shop's accounts, inside the same transaction. An e-mail already used by another
-- shop is refused (one account = one shop: the login page must know where to go). Closed accounts
-- (…@pilotix.invalid) and the demo accounts (…@demo.pilotix.dz, opened from the demo button) are not listed.
CREATE OR REPLACE FUNCTION platform.sync_login() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  sid   integer;
  e_old text;
  e_new text;
BEGIN
  SELECT id INTO sid FROM platform.shops WHERE schema_name = TG_TABLE_SCHEMA;
  IF sid IS NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN e_old := lower(OLD.email); END IF;
  IF TG_OP <> 'DELETE' THEN e_new := lower(NEW.email); END IF;
  IF e_new LIKE '%@pilotix.invalid' OR e_new LIKE '%@demo.pilotix.dz' OR e_new = '' THEN e_new := NULL; END IF;
  IF e_old IS NOT NULL AND e_old IS DISTINCT FROM e_new THEN
    DELETE FROM platform.logins WHERE email = e_old AND shop_id = sid;
  END IF;
  IF e_new IS NOT NULL AND e_new IS DISTINCT FROM e_old THEN
    INSERT INTO platform.logins (email, shop_id) VALUES (e_new, sid)
      ON CONFLICT (email) DO UPDATE SET shop_id = EXCLUDED.shop_id WHERE platform.logins.shop_id = EXCLUDED.shop_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cet email est déjà utilisé' USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NULL;
END $f$;
`;

// One e-mail, several shops (the owner of two shops, an agent working for two clients): the login index lists every
// shop of an e-mail. Sign-up by the shops themselves (its log: platform.signups), and their own domain names
// (myshop.com) for their landing pages. (p003 then gives every person one account: one password for all their shops.)
const P002 = `
ALTER TABLE platform.logins DROP CONSTRAINT IF EXISTS logins_pkey;
ALTER TABLE platform.logins ADD CONSTRAINT logins_pkey PRIMARY KEY (email, shop_id);

CREATE OR REPLACE FUNCTION platform.sync_login() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  sid   integer;
  e_old text;
  e_new text;
BEGIN
  SELECT id INTO sid FROM platform.shops WHERE schema_name = TG_TABLE_SCHEMA;
  IF sid IS NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN e_old := lower(OLD.email); END IF;
  IF TG_OP <> 'DELETE' THEN e_new := lower(NEW.email); END IF;
  IF e_new LIKE '%@pilotix.invalid' OR e_new LIKE '%@demo.pilotix.dz' OR e_new = '' THEN e_new := NULL; END IF;
  IF e_old IS NOT NULL AND e_old IS DISTINCT FROM e_new THEN
    DELETE FROM platform.logins WHERE email = e_old AND shop_id = sid;
  END IF;
  IF e_new IS NOT NULL AND e_new IS DISTINCT FROM e_old THEN
    INSERT INTO platform.logins (email, shop_id) VALUES (e_new, sid) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $f$;

ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS self_signup       boolean NOT NULL DEFAULT false;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS signup_ip         text;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS domain            text;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS domain_status     text NOT NULL DEFAULT 'none' CHECK (domain_status IN ('none', 'pending', 'ok'));
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS domain_checked_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS shops_domain ON platform.shops (domain) WHERE domain IS NOT NULL;

-- sign-ups (limits per address and per e-mail) and the links that confirm a shop owner's e-mail
CREATE TABLE IF NOT EXISTS platform.signups (
  id      serial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  ip      text,
  email   text        NOT NULL,
  shop_id integer REFERENCES platform.shops(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS signups_ip ON platform.signups (ip, at DESC);
CREATE INDEX IF NOT EXISTS signups_email ON platform.signups (email, at DESC);

CREATE TABLE IF NOT EXISTS platform.email_checks (
  token_hash text        PRIMARY KEY,
  shop_id    integer     NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE,
  email      text        NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

/**
 * Accounts (one e-mail, one password, several stores), each store's owner (who created it), sign-ups by e-mail,
 * invitations, numbered payment receipts, messages between stores and Pilotix, reminders already sent, the control
 * room's two-step codes, referrals, and the plans' new limits.
 */
const P003 = `
-- a shop its owner deleted: its row stays (payments, journal), its data is gone
ALTER TABLE platform.shops DROP CONSTRAINT IF EXISTS shops_status_check;
ALTER TABLE platform.shops ADD CONSTRAINT shops_status_check CHECK (status IN ('active', 'suspended', 'archived', 'deleted'));
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS owner_account_id integer;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS deleted_at       timestamptz;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS max_drivers      integer;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS self_signup      boolean NOT NULL DEFAULT false;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS referral_code    text;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS referred_by      integer REFERENCES platform.shops(id);
CREATE UNIQUE INDEX IF NOT EXISTS shops_referral_code ON platform.shops (referral_code) WHERE referral_code IS NOT NULL;

ALTER TABLE platform.plans ADD COLUMN IF NOT EXISTS max_drivers integer;

-- one person = one account (e-mail, password), whatever the number of stores they work in
CREATE TABLE IF NOT EXISTS platform.accounts (
  id                serial PRIMARY KEY,
  email             text        NOT NULL UNIQUE,
  name              text        NOT NULL DEFAULT '',
  language          text        NOT NULL DEFAULT 'fr',
  -- null: invited, the password is not chosen yet
  password_hash     text,
  token_version     integer     NOT NULL DEFAULT 0,
  email_verified_at timestamptz,
  -- stores this person may own (null = the platform's setting)
  max_stores        integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_login_at     timestamptz
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_owner_account') THEN
    ALTER TABLE platform.shops ADD CONSTRAINT shops_owner_account FOREIGN KEY (owner_account_id) REFERENCES platform.accounts(id);
  END IF;
END $$;

-- one-time links of an account: new password, invitation (choose a password), e-mail check
CREATE TABLE IF NOT EXISTS platform.account_tokens (
  token_hash   text PRIMARY KEY,
  account_id   integer     NOT NULL REFERENCES platform.accounts(id) ON DELETE CASCADE,
  kind         text        NOT NULL CHECK (kind IN ('reset', 'invite', 'verify')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS account_tokens_account ON platform.account_tokens (account_id, created_at DESC);

-- a sign-up waits for its e-mail to be confirmed (nothing is created before)
CREATE TABLE IF NOT EXISTS platform.signup_requests (
  id              serial PRIMARY KEY,
  token_hash      text        NOT NULL UNIQUE,
  email           text        NOT NULL,
  name            text        NOT NULL,
  phone           text,
  store_name      text        NOT NULL,
  slug            text,
  password_hash   text        NOT NULL,
  language        text        NOT NULL DEFAULT 'fr',
  referral_code   text,
  -- when the person accepted the terms of use and the privacy policy
  terms_at        timestamptz NOT NULL,
  ip              text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  shop_id         integer
);
CREATE INDEX IF NOT EXISTS signup_requests_created ON platform.signup_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS signup_requests_email ON platform.signup_requests (email, created_at DESC);

-- payment receipts: one number per payment, counted per year (PX-2026-0001)
ALTER TABLE platform.payments ADD COLUMN IF NOT EXISTS receipt_no text;
CREATE UNIQUE INDEX IF NOT EXISTS payments_receipt ON platform.payments (receipt_no) WHERE receipt_no IS NOT NULL;

-- « Contacter Pilotix »: a store writes, Pilotix answers (the store chooses what it tells)
CREATE TABLE IF NOT EXISTS platform.support_threads (
  id           serial PRIMARY KEY,
  shop_id      integer     NOT NULL REFERENCES platform.shops(id),
  author_email text        NOT NULL,
  author_name  text        NOT NULL,
  subject      text        NOT NULL,
  status       text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  unread_staff boolean     NOT NULL DEFAULT true,
  unread_shop  boolean     NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_threads_shop ON platform.support_threads (shop_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS support_threads_updated ON platform.support_threads (updated_at DESC);
CREATE TABLE IF NOT EXISTS platform.support_messages (
  id         serial PRIMARY KEY,
  thread_id  integer     NOT NULL REFERENCES platform.support_threads(id) ON DELETE CASCADE,
  from_staff boolean     NOT NULL,
  author     text        NOT NULL,
  body       text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_messages_thread ON platform.support_messages (thread_id, id);

-- reminders already e-mailed (one per shop, kind and end date)
CREATE TABLE IF NOT EXISTS platform.reminders (
  shop_id integer     NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE,
  kind    text        NOT NULL,
  ends_at text        NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, kind, ends_at)
);

-- control room: the code e-mailed at each login (two-step login)
CREATE TABLE IF NOT EXISTS platform.staff_codes (
  id         serial PRIMARY KEY,
  staff_id   integer     NOT NULL REFERENCES platform.staff(id) ON DELETE CASCADE,
  code_hash  text        NOT NULL,
  attempts   integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS staff_codes_staff ON platform.staff_codes (staff_id, created_at DESC);

-- referrals: a store brought another one; its reward when that one first pays
CREATE TABLE IF NOT EXISTS platform.referrals (
  id               serial PRIMARY KEY,
  referrer_shop_id integer     NOT NULL REFERENCES platform.shops(id),
  referred_shop_id integer     NOT NULL UNIQUE REFERENCES platform.shops(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  rewarded_at      timestamptz,
  reward_months    integer,
  payment_id       integer
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON platform.referrals (referrer_shop_id);
`;

// Cloudflare Turnstile, managed by Pilotix for every shop: the widgets it made in the platform's Cloudflare account
// (10 domains each on the free plan) and the domains in each; the account id and its API token are platform settings.
const P004 = `
CREATE TABLE IF NOT EXISTS platform.turnstile_widgets (
  sitekey    text        PRIMARY KEY,
  secret     text        NOT NULL,
  name       text        NOT NULL,
  domains    text[]      NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

// Confirmation agencies. An agency is a « shop » of its own kind: its team logs in on the same page as a store's and
// lands in the agency's space. Stores and agencies have a public code (typed to find each other); an agency has its
// usual prices and is checked by Pilotix before it can work. A link joins an agency to a store: asked by either side,
// accepted by the other; it carries the agency's prices (only the agency sets them), the tasks (confirmation, suivi)
// and the store's products given to the agency (only the store chooses them). The agency's people work on the store's
// orders from the agency's space; its bills are its monthly payment requests to the store.
const P005 = `
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'store';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_kind_check') THEN
    ALTER TABLE platform.shops ADD CONSTRAINT shops_kind_check CHECK (kind IN ('store', 'agency'));
  END IF;
END $$;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS public_code text;
CREATE UNIQUE INDEX IF NOT EXISTS shops_public_code ON platform.shops (public_code) WHERE public_code IS NOT NULL;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS agency_verified_at timestamptz;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS agency_prices jsonb;
ALTER TABLE platform.signup_requests ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'store';

CREATE TABLE IF NOT EXISTS platform.agency_links (
  id             serial PRIMARY KEY,
  agency_id      integer     NOT NULL REFERENCES platform.shops(id),
  store_id       integer     NOT NULL REFERENCES platform.shops(id),
  status         text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'refused', 'cancelled', 'ended')),
  requested_by   text        NOT NULL CHECK (requested_by IN ('agency', 'store')),
  requester      text        NOT NULL DEFAULT '',
  tasks          jsonb       NOT NULL DEFAULT '["confirmation"]',
  prices         jsonb       NOT NULL,
  -- new prices from the agency, waiting for the store's yes (the old ones stay until then)
  prices_new     jsonb,
  -- null = every product (also the new ones); else the ids of the products the store gives
  products       jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  answered_at    timestamptz,
  started_at     timestamptz,
  ended_at       timestamptz,
  ended_by       text
);
CREATE UNIQUE INDEX IF NOT EXISTS agency_links_open ON platform.agency_links (agency_id, store_id) WHERE status IN ('pending', 'active');
CREATE INDEX IF NOT EXISTS agency_links_store ON platform.agency_links (store_id, status);
CREATE INDEX IF NOT EXISTS agency_links_agency ON platform.agency_links (agency_id, status);

-- the agency's payment requests to a store: one per month, its numbers kept as they were counted
CREATE TABLE IF NOT EXISTS platform.agency_bills (
  id           serial PRIMARY KEY,
  link_id      integer     NOT NULL REFERENCES platform.agency_links(id),
  month        text        NOT NULL,
  amount       integer     NOT NULL CHECK (amount >= 0),
  details      jsonb       NOT NULL,
  status       text        NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'paid', 'received')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz,
  received_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS agency_bills_month ON platform.agency_bills (link_id, month);
`;

// Marketers: a partner's space like an agency's (its team, its sellers, its prices, its bills) for the people who run
// the stores' ads. Same links and bills as the agencies (agency_links.agency_id is the partner, whatever its kind);
// the store gives it products, and it gets paid on its ad sets' results.
const P006 = `
ALTER TABLE platform.shops DROP CONSTRAINT IF EXISTS shops_kind_check;
ALTER TABLE platform.shops ADD CONSTRAINT shops_kind_check CHECK (kind IN ('store', 'agency', 'marketer'));
`;

// Every account has its own phone number (one number = one account), proven once, when the account is opened, by a
// code sent by WhatsApp when Pilotix turned the code on (control room › Réglages). The codes: 6 digits, kept hashed, 10
// minutes, 5 tries; a sign-up's code belongs to no account yet (account_id null).
const P007 = `
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS phone             text;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_phone ON platform.accounts (phone) WHERE phone IS NOT NULL;
ALTER TABLE platform.signup_requests ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS platform.phone_codes (
  id         serial PRIMARY KEY,
  account_id integer     REFERENCES platform.accounts(id) ON DELETE CASCADE,
  phone      text        NOT NULL,
  code_hash  text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  attempts   integer     NOT NULL DEFAULT 0,
  used_at    timestamptz
);
CREATE INDEX IF NOT EXISTS phone_codes_account ON platform.phone_codes (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS phone_codes_phone ON platform.phone_codes (phone, created_at DESC);
`;

// Pro marketers: a marketer's space paid by the month (staff turn it on: control room › Marketers) shows on Pilotix's
// list of marketers (the stores' search and the public page). Its own words (pro_profile), the numbers Pilotix last
// counted across the stores its people worked for (pro_stats, counted again when older than a few hours), its paid
// months (pro_payments) and its request (pro_asked_at: « Passer Pro », until staff answer).
const P008 = `
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS pro_until    timestamptz;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS pro_asked_at timestamptz;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS pro_profile  jsonb;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS pro_stats    jsonb;
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS pro_stats_at timestamptz;
CREATE TABLE IF NOT EXISTS platform.pro_payments (
  id          serial PRIMARY KEY,
  shop_id     integer     NOT NULL REFERENCES platform.shops(id),
  amount      integer     NOT NULL CHECK (amount >= 0),
  method      text        NOT NULL,
  months      integer     NOT NULL CHECK (months BETWEEN 1 AND 36),
  period_from timestamptz NOT NULL,
  period_to   timestamptz NOT NULL,
  note        text,
  created_by  integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pro_payments_shop ON platform.pro_payments (shop_id, created_at DESC);
`;

// The fake-order learning shared by every seller (« le réseau Pilotix », platform/reputation.ts): for each phone number
// and each device, the stores that ended badly with it (agent found it fake / a wrong number, parcel refused, device
// marked). Only a keyed hash of the number / the fingerprint is kept, never the number itself; owner_key is the business
// (one owner's several stores count once). Rebuilt store by store by the job « fraud-reputation ».
const P009 = `
CREATE TABLE IF NOT EXISTS platform.fraud_reputation (
  key         text        NOT NULL,
  shop_id     integer     NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE,
  owner_key   text        NOT NULL,
  bad_n       integer     NOT NULL DEFAULT 1,
  last_bad    timestamptz NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, shop_id)
);
CREATE INDEX IF NOT EXISTS fraud_reputation_shop ON platform.fraud_reputation (shop_id);
`;

// The control room's « Pilotix Protection System » page: how the protection of every store grows, day by day (Algeria
// days, 'YYYY-MM-DD'). The job « fraud-reputation » writes the landing orders of all stores (received, blocked, to check,
// caught by the network, by an attacked ad) for the last 90 days, and the network's size once per day (null before the
// network existed: the chart shows nothing rather than a made-up zero); and each store's last 30 days.
const P010 = `
ALTER TABLE platform.fraud_reputation ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'phone';
CREATE TABLE IF NOT EXISTS platform.protection_daily (
  day         text        PRIMARY KEY,
  stores      integer,
  sharing     integer,
  phones      integer,
  devices     integer,
  agreed      integer,
  orders      integer     NOT NULL DEFAULT 0,
  blocked     integer     NOT NULL DEFAULT 0,
  review      integer     NOT NULL DEFAULT 0,
  network     integer     NOT NULL DEFAULT 0,
  campaign    integer     NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS platform.protection_stores (
  shop_id     integer     PRIMARY KEY REFERENCES platform.shops(id) ON DELETE CASCADE,
  orders      integer     NOT NULL DEFAULT 0,
  blocked     integer     NOT NULL DEFAULT 0,
  review      integer     NOT NULL DEFAULT 0,
  network     integer     NOT NULL DEFAULT 0,
  campaign    integer     NOT NULL DEFAULT 0,
  shared      integer     NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
`;

// The buyers' quality, day by day and per store: the orders not sent again, those that turned out real (confirmed or
// delivered) and those that turned out fake (blocked, or fake / wrong number for the agent).
const P011 = `
ALTER TABLE platform.protection_daily ADD COLUMN IF NOT EXISTS buyers integer NOT NULL DEFAULT 0;
ALTER TABLE platform.protection_daily ADD COLUMN IF NOT EXISTS good integer NOT NULL DEFAULT 0;
ALTER TABLE platform.protection_daily ADD COLUMN IF NOT EXISTS bad integer NOT NULL DEFAULT 0;
ALTER TABLE platform.protection_stores ADD COLUMN IF NOT EXISTS buyers integer NOT NULL DEFAULT 0;
ALTER TABLE platform.protection_stores ADD COLUMN IF NOT EXISTS good integer NOT NULL DEFAULT 0;
ALTER TABLE platform.protection_stores ADD COLUMN IF NOT EXISTS bad integer NOT NULL DEFAULT 0;
`;

/**
 * « Mes boutiques »: a boutique's former links (the first part of its pages' address before it changed). They keep
 * leading to it — its pages send people to the new address, its webhooks answer as before — and no other boutique can
 * take them.
 */
const P017 = `
CREATE TABLE IF NOT EXISTS platform.shop_old_slugs (
  slug       text        PRIMARY KEY,
  shop_id    integer     NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_old_slugs_shop ON platform.shop_old_slugs (shop_id, created_at DESC);
`;

/**
 * One plan per seller: a plan says how many boutiques its seller may have (null: the platform's general number). The
 * seller's first boutique holds the plan and its payments; their other boutiques follow it (platform/shops.ts). The
 * plans made at the start get their number once (a plan the owner changed keeps his).
 */
const P019 = `
ALTER TABLE platform.plans ADD COLUMN IF NOT EXISTS max_stores integer;
UPDATE platform.plans SET max_stores = CASE code WHEN 'essentiel' THEN 1 WHEN 'pro' THEN 3 WHEN 'business' THEN 10 WHEN 'interne' THEN 100 END
 WHERE max_stores IS NULL AND code IN ('essentiel', 'pro', 'business', 'interne');
`;

const P023 = `
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS password_by text;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS password_owner integer;
UPDATE platform.accounts a SET password_by = 'admin', password_owner = (
    SELECT s.owner_account_id FROM platform.logins l JOIN platform.shops s ON s.id = l.shop_id
     WHERE l.email = a.email AND s.owner_account_id IS NOT NULL AND s.owner_account_id <> a.id ORDER BY s.id LIMIT 1)
 WHERE a.password_by IS NULL AND a.password_hash IS NOT NULL AND a.email_verified_at IS NULL;
`;

const P029 = `
UPDATE platform.plans SET features = features || '["-pilotai/social"]'::jsonb
 WHERE features @> '["-pilotai/cm"]'::jsonb AND NOT features @> '["-pilotai/social"]'::jsonb;
UPDATE platform.shops SET features_off = features_off || '["pilotai/social"]'::jsonb
 WHERE features_off @> '["pilotai/cm"]'::jsonb AND NOT features_off @> '["pilotai/social"]'::jsonb;
UPDATE platform.shops SET features_on = features_on || '["pilotai/social"]'::jsonb
 WHERE features_on @> '["pilotai/cm"]'::jsonb AND NOT features_on @> '["pilotai/social"]'::jsonb;
`;

// The login index kept in step with every shop's accounts. Shared tables: all shops' profiles are in public.profiles,
// each row with its shop_id; before them, the shop was the table's schema.
const SHARED_LOGIN_SQL = `
CREATE OR REPLACE FUNCTION platform.sync_login() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  sid   integer;
  e_old text;
  e_new text;
BEGIN
  IF TG_TABLE_SCHEMA = 'public' AND to_regproc('public.px_shop_id') IS NOT NULL THEN
    IF TG_OP = 'DELETE' THEN sid := OLD.shop_id; ELSE sid := NEW.shop_id; END IF;
  ELSE
    SELECT id INTO sid FROM platform.shops WHERE schema_name = TG_TABLE_SCHEMA;
  END IF;
  IF sid IS NULL THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN e_old := lower(OLD.email); END IF;
  IF TG_OP <> 'DELETE' THEN e_new := lower(NEW.email); END IF;
  IF e_new LIKE '%@pilotix.invalid' OR e_new LIKE '%@demo.pilotix.dz' OR e_new = '' THEN e_new := NULL; END IF;
  IF e_old IS NOT NULL AND e_old IS DISTINCT FROM e_new THEN
    DELETE FROM platform.logins WHERE email = e_old AND shop_id = sid;
  END IF;
  IF e_new IS NOT NULL AND e_new IS DISTINCT FROM e_old THEN
    INSERT INTO platform.logins (email, shop_id) VALUES (e_new, sid) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $f$;
`;

// « J'ai payé » (the pay window of a store): the receipt's photo (a small JPEG as a data URL, its only copy), the period
// asked (1 or 12 months) and its amount from the plan. Pending until the control room accepts it (a row of
// platform.payments, payment_id) or refuses it (reason). wa_status: the WhatsApp message to Pilotix's team ('sent',
// 'off' when not set up, or the error). One pending claim per shop at a time.
const PAYMENT_CLAIMS_SQL = `
CREATE TABLE IF NOT EXISTS platform.payment_claims (
  id          serial PRIMARY KEY,
  shop_id     integer     NOT NULL REFERENCES platform.shops(id),
  plan_id     integer REFERENCES platform.plans(id),
  months      integer     NOT NULL CHECK (months IN (1, 12)),
  amount      integer     NOT NULL CHECK (amount >= 0),
  method      text        NOT NULL,
  reference   text,
  photo       text,
  status      text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
  reason      text,
  sent_by     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz,
  decided_by  integer,
  payment_id  integer REFERENCES platform.payments(id),
  wa_status   text
);
CREATE INDEX IF NOT EXISTS payment_claims_shop ON platform.payment_claims (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_claims_status ON platform.payment_claims (status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS payment_claims_one_pending ON platform.payment_claims (shop_id) WHERE status = 'pending';
`;

const REFERRAL_PERIOD_SQL = `
-- Referral › Referral: the period the free months covered (« used » / « left »), and when the referrer was told of the sign-up
ALTER TABLE platform.referrals ADD COLUMN IF NOT EXISTS reward_from timestamptz;
ALTER TABLE platform.referrals ADD COLUMN IF NOT EXISTS reward_to timestamptz;
ALTER TABLE platform.referrals ADD COLUMN IF NOT EXISTS told_at timestamptz;
`;

/**
 * AI assistants linked to an account (Claude, ChatGPT: core mcp-server.ts): one line per link — whose it is (a person's
 * account in one boutique), which assistant asked (and whether it has a secret to show), the code it was given once
 * (its fingerprint), the counter of its renewal key, when it was last used, when and why it was cut. No key is kept
 * readable.
 */
const MCP_SQL = `
CREATE TABLE IF NOT EXISTS platform.mcp_grants (
  id              bigserial PRIMARY KEY,
  shop_id         bigint      NOT NULL,
  profile_id      bigint      NOT NULL,
  token_version   integer     NOT NULL DEFAULT 0,
  client_hash     text        NOT NULL,
  client_auth     boolean     NOT NULL DEFAULT false,
  client_name     text        NOT NULL,
  redirect_uri    text        NOT NULL,
  scope           text        NOT NULL DEFAULT 'read',
  code_hash       text        NOT NULL,
  code_challenge  text        NOT NULL,
  code_expires_at timestamptz NOT NULL,
  code_used_at    timestamptz,
  refresh_salt    text        NOT NULL,
  refresh_n       integer     NOT NULL DEFAULT 0,
  rotated_at      timestamptz,
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  revoked_why     text
);
CREATE INDEX IF NOT EXISTS mcp_grants_person ON platform.mcp_grants (shop_id, profile_id) WHERE revoked_at IS NULL;
`;

/** R-11a: the fingerprint of the secret an assistant showed last (never the secret), for mcp-server.ts › mcpToken. */
const MCP_CLIENT_SECRET_SQL = `
ALTER TABLE platform.mcp_grants ADD COLUMN IF NOT EXISTS client_secret_hash text NOT NULL DEFAULT '';
`;

/**
 * The AI assistants' log (Mon profil › Assistants IA › Journal): one line per tool an assistant used, and per change of
 * what a link may do — whose link (a person in a boutique), which assistant (its name and site, kept here so a line
 * outlives its link), what it asked in a few short facts (a phone number cut), what came of it. Kept 90 days.
 * And on each link, the parts of Pilotix it may change: turned on by its person in Mon profil, never from the
 * assistant's side (« Autoriser » only ever gives reading).
 */
const MCP_LOG_SQL = `
ALTER TABLE platform.mcp_grants ADD COLUMN IF NOT EXISTS write_parts text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS platform.mcp_log (
  id          bigserial   PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  shop_id     bigint      NOT NULL,
  profile_id  bigint      NOT NULL,
  grant_id    bigint,
  client      text        NOT NULL DEFAULT '',
  host        text        NOT NULL DEFAULT '',
  kind        text        NOT NULL,
  tool        text        NOT NULL,
  detail      jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS mcp_log_shop ON platform.mcp_log (shop_id, id DESC);
CREATE INDEX IF NOT EXISTS mcp_log_person ON platform.mcp_log (shop_id, profile_id, id DESC);
CREATE INDEX IF NOT EXISTS mcp_log_at ON platform.mcp_log (at);
`;

/**
 * The photo addresses an AI assistant used (core mcp-server.ts › mcpPhotoAdd): the tool add_product_photo gives a
 * signed address that waits 10 minutes; its number is written here when the photo arrives, so it serves once. A day
 * later the line goes (the address is long over).
 */
const MCP_UPLOADS_SQL = `
CREATE TABLE IF NOT EXISTS platform.mcp_uploads (
  nonce     text        PRIMARY KEY,
  grant_id  bigint      NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_uploads_at ON platform.mcp_uploads (at);
`;

/**
 * « Mes appareils »: each person's phones and computers, and the boutiques each one is turned on in. Its own step:
 * written into p003 on 23 Nov 2026, it never reached the servers that had run p003 long before (« Mes appareils » and
 * every notification of a store answered « Erreur du serveur », the depot's scanner too). « Mes appareils » was taken
 * out of Pilotix on 24 Nov 2026 (owner's ask): nothing reads or writes these two tables any more; they stay empty.
 */
const NOTIFICATION_DEVICES_SQL = `
CREATE TABLE IF NOT EXISTS platform.notification_devices (
  owner_key text NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('phone', 'pc')),
  enabled boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, id)
);
CREATE TABLE IF NOT EXISTS platform.notification_device_subscriptions (
  owner_key text NOT NULL,
  device_id uuid NOT NULL,
  shop_id integer NOT NULL REFERENCES platform.shops(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  PRIMARY KEY (owner_key, device_id, shop_id),
  FOREIGN KEY (owner_key, device_id) REFERENCES platform.notification_devices(owner_key, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS notification_device_endpoint ON platform.notification_device_subscriptions(shop_id, endpoint);
`;

/**
 * The alerts a store lets its agency send (Partenaires › the agency's tasks; modules/agencies.ts, agencybell.ts). Its own
 * step: written into p005 on 23 Nov 2026, it never reached the servers that had run p005 long before. A change to the
 * platform's tables is always a new step at the end, never an edit of an old one (test/platformsteps.test.ts).
 */
const AGENCY_ALERTS_SQL = `
ALTER TABLE platform.agency_links ADD COLUMN IF NOT EXISTS agency_alerts jsonb NOT NULL DEFAULT '[]';
`;

/** p049: a store's kind of business (« produits » or a service: shared business.ts › BUSINESSES), and the sign-up's choice. */
const BUSINESS_SQL = `
ALTER TABLE platform.shops ADD COLUMN IF NOT EXISTS business text NOT NULL DEFAULT 'produits';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_business_check') THEN
    ALTER TABLE platform.shops ADD CONSTRAINT shops_business_check CHECK (business IN ('produits', 'formation', 'ecole', 'cabinet', 'salon'));
  END IF;
END $$;
ALTER TABLE platform.signup_requests ADD COLUMN IF NOT EXISTS business text NOT NULL DEFAULT 'produits';
`;

/** p050: a person's second login step (twostep.ts): the app's secret (sealed), on or not, the last step used, the backup codes left (hashed). */
const ACCOUNT_TWO_STEP_SQL = `
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS totp_on boolean NOT NULL DEFAULT false;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS totp_step bigint;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS totp_at timestamptz;
ALTER TABLE platform.accounts ADD COLUMN IF NOT EXISTS totp_backup text[] NOT NULL DEFAULT '{}';
`;

export const PLATFORM_MIGRATIONS: [string, string][] = [
  ['p001_platform', P001],
  ['p002_accounts_signup_domains', P002],
  ['p003_accounts_privacy', P003],
  ['p004_turnstile', P004],
  ['p005_agencies', P005],
  ['p006_marketers', P006],
  ['p007_account_phone', P007],
  ['p008_pro_marketers', P008],
  ['p009_fraud_reputation', P009],
  ['p010_protection_history', P010],
  ['p011_buyer_quality', P011],
  // Pilot AI: what Dellal learns from every sharing shop's chats (modules/pilotlearn.ts)
  ['p012_pilot_ai', PILOT_PLATFORM_SQL],
  // what each shop's AI costs (Dellal, Pilot Comments, AI Spy), counted by dellal-server › complete() (platform/aiusage.ts)
  ['p013_ai_usage', AI_USAGE_SQL],
  // Darija (lahja) lessons: the shops' corrections and what Dellal learned, waiting for Pilotix; the ones every shop uses
  ['p014_lahja', LAHJA_PLATFORM_SQL],
  ['p015_darija_book', DARIJA_BOOK_SQL],
  // the vocabulary book: the Darija words of every shop's AI agents, and what the corrections taught (modules/vocab.ts)
  ['p016_vocab', VOCAB_PLATFORM_SQL],
  // « Mes boutiques »: a boutique's former links still lead to it (modules/boutiques.ts)
  ['p017_old_slugs', P017],
  // linked Facebook / TikTok accounts (Pilot AI › Comptes): their tokens, their Pages and ad accounts, what each boutique uses
  ['p018_social', SOCIAL_PLATFORM_SQL],
  // one plan per seller: the boutiques a plan allows; the seller's other boutiques follow their first one
  ['p019_seller_plan', P019],
  // a Page taken by a boutique before Facebook showed its Instagram (a login without Instagram's permissions): the
  // Instagram a later login brought, so Instagram's messages find the boutique (modules/social.ts › writeUse from now on)
  [
    'p020_social_ig',
    `UPDATE platform.social_uses u SET ig_id = a.extra->'ig'->>'id' FROM platform.social_assets a
      WHERE a.id = u.asset_id AND u.kind = 'page' AND u.ig_id IS DISTINCT FROM (a.extra->'ig'->>'id');`,
  ],
  // when Meta last sent something for each Page / Instagram account (Pilot AI › Comptes › « Tester »)
  ['p021_social_hooks', SOCIAL_HOOKS_SQL],
  // when Meta last sent a customer's comment for each Page / Instagram account (Pilot AI › Comptes › « Tester »)
  ['p022_social_comments', `ALTER TABLE platform.social_hooks ADD COLUMN IF NOT EXISTS comment_at timestamptz;`],
  // who chose the account's password: the person ('self'), or a store's admin ('admin': it only opens the stores of
  // that seller, password_owner); accounts made by a store's admin and never proven by their e-mail were such
  ['p023_password_by', P023],
  // « Se déconnecter »: that session's token stops at once on the server (until it would have ended anyway)
  [
    'p024_revoked_tokens',
    `CREATE TABLE IF NOT EXISTS platform.revoked_tokens (jti text PRIMARY KEY, exp timestamptz NOT NULL, at timestamptz NOT NULL DEFAULT now());
     CREATE INDEX IF NOT EXISTS revoked_tokens_at ON platform.revoked_tokens (at);`,
  ],
  // Meta's data deletion requests: their codes (Facebook Login for Business › Data Deletion Request URL)
  ['p025_social_deletions', SOCIAL_DELETIONS_SQL],
  // « Oui, c'est ma boutique »: a linked Facebook / TikTok account waits for its tab's yes before a boutique gets it
  ['p026_social_confirm', SOCIAL_CONFIRM_SQL],
  // the control room's authenticator app (platform/totp.ts): its secret (sealed), on or not, the last step used
  [
    'p027_staff_totp',
    `ALTER TABLE platform.staff ADD COLUMN IF NOT EXISTS totp_secret text;
     ALTER TABLE platform.staff ADD COLUMN IF NOT EXISTS totp_on boolean NOT NULL DEFAULT false;
     ALTER TABLE platform.staff ADD COLUMN IF NOT EXISTS totp_step bigint;`,
  ],
  // Pilot AI's two pushes: nothing Pilotix changes reaches the shops before « Push sur le serveur » — the vocabulary's
  // working copy and the copy in test, the draft of the Darija rules, the versions of « Push en test » (pilotlearn.ts)
  ['p028_pilot_release', VOCAB_COPIES_SQL + DARIJA_DRAFT_SQL + RELEASE_SQL],
  // « Pilot Content » (Pilot AI › social): its own switch, out of Pilot Comments where its calendar began. The plans
  // and boutiques that had Pilot Comments off (or on, on top of their plan) get the same for it, so nobody gains or loses it
  ['p029_social_manager', P029],
  // Pilot AI › the 10-question exam: each exam of a version, its ten chats and their marks (pilotexam.ts)
  ['p030_pilot_exams', EXAM_SQL],
  // Pilotix's own sales lessons (no mistakes, a chat in order, the photos): approved in Pilotix's name, they wait for the
  // next « Push en test » like any coach lesson (pilotexamdata.ts)
  ['p031_pilotix_lessons', pilotixLessonsSql()],
  // Pilot AI › the exam's 100 situations: the ten an exam asks (one per stage, the missed ones first), kept with it
  ['p032_exam_plan', EXAM_PLAN_SQL],
  // AI Spy on Pilotix's key: each shop's searches per day (its daily limit, the control room's board)
  ['p033_spy_searches', SPY_SEARCHES_SQL],
  // Pilot AI › the lesson test: after « Push en test », ten cases on the new lessons, decided by the coach (pilotcases.ts)
  ['p034_case_tests', CASES_SQL],
  // shared tables: an account's shop is the row's own shop_id (every shop's profiles are in public.profiles)
  ['p035_shared_login_sync', SHARED_LOGIN_SQL],
  // the list of shops finds each shop's main boutique by its owner's account (it read every shop once per shop)
  ['p036_shops_owner_index', `CREATE INDEX IF NOT EXISTS shops_owner ON platform.shops (owner_account_id, primary_shop DESC, id) WHERE kind = 'store'`],
  // « J'ai payé »: a store sends its BaridiMob / CCP receipt, the control room checks it (Valider: a real payment)
  ['p037_payment_claims', PAYMENT_CLAIMS_SQL],
  // AI credits (Espace créateur): each shop's wallet and its moves; a pack is bought with « J'ai payé » (months = 0)
  ['p038_ai_credits', CREDITS_SQL],
  ['p039_referral_period', REFERRAL_PERIOD_SQL],
  // AI assistants (Claude, ChatGPT) linked to a person's account in a boutique: https://<site>/mcp (core mcp-server.ts)
  ['p040_mcp', MCP_SQL],
  // their log (what each assistant did) and the parts each link may change (Mon profil › Assistants IA)
  ['p041_mcp_log', MCP_LOG_SQL],
  // the photo addresses an assistant used (add_product_photo: each one once)
  ['p042_mcp_uploads', MCP_UPLOADS_SQL],
  // Meta's two doors (Pilot AI › Comptes): a linked account's part ('ads': « Publicité Meta », a connection of its own)
  ['p043_social_part', SOCIAL_PART_SQL],
  // Meta's ad accounts: a boutique uses the ones it ticked (the login's tab, Pilot AI › Comptes), and those alone
  ['p044_social_ads_picked', SOCIAL_PICKED_SQL],
  // « Mes appareils » (modules/push.ts): its two tables, never made on the servers that had already run p003
  ['p045_notification_devices', NOTIFICATION_DEVICES_SQL],
  // the alerts a store lets its agency send: their column, never made on the servers that had already run p005
  ['p046_agency_alerts', AGENCY_ALERTS_SQL],
  // Pilotix shield (P1-00): a door of the server switched off for a while, with no deploy and no restart (shields.ts)
  ['p047_shields', SHIELDS_SQL],
  // « La facture du mois » (R-12): the lines typed by hand each month and each line's limit (bill.ts)
  ['p048_bill', BILL_SQL],
  // a store's kind of business (shared business.ts, the owner 21 Dec 2026): « produits » for every store before it, a
  // service for the sellers who chose one at the sign-up (kept with the request until the e-mail is confirmed)
  ['p049_business', BUSINESS_SQL],
  // the second step of a shop person's login (ledger R-06, optional)
  ['p050_account_two_step', ACCOUNT_TWO_STEP_SQL],
  // an AI assistant's own secret, its fingerprint: its link outlives a change of the server's login key (R-11a)
  ['p051_mcp_client_secret', MCP_CLIENT_SECRET_SQL],
];

/** Creates or updates the platform's tables. */
export async function migratePlatform(t: Tenancy): Promise<string[]> {
  await t.exec('public', 'CREATE SCHEMA IF NOT EXISTS platform; CREATE TABLE IF NOT EXISTS platform.migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  // shared tables: the app's role may use the platform's schema (and every table made in it from now on)
  await t.exec('public', GRANTS_SQL);
  const done = new Set((await t.platform.query<{ name: string }>('SELECT name FROM platform.migrations')).map((r) => r.name));
  const applied: string[] = [];
  for (const [name, sql] of PLATFORM_MIGRATIONS) {
    if (done.has(name)) continue;
    await t.exec('public', sql);
    await t.platform.query('INSERT INTO platform.migrations (name) VALUES ($1)', [name]);
    applied.push(name);
  }
  // the app's role (shared tables) may use the platform's tables, the new ones too
  await t.exec('public', GRANTS_SQL);
  return applied;
}

/** The trigger that keeps platform.logins in step with a shop's accounts (created once per shop schema). */
export async function ensureLoginTrigger(t: Tenancy, schema: string): Promise<void> {
  // shared tables: one trigger on public.profiles serves every shop
  if (schema !== 'public' && (await t.platform.query(`SELECT to_regproc('public.px_shop_id') IS NOT NULL AS s`))[0]?.s === true) return;
  await t.exec(
    schema,
    `DO $$ BEGIN
       IF to_regclass('profiles') IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM pg_trigger WHERE tgname = 'profiles_login_sync' AND tgrelid = to_regclass('profiles')) THEN
         CREATE TRIGGER profiles_login_sync AFTER INSERT OR DELETE OR UPDATE OF email ON profiles
           FOR EACH ROW EXECUTE FUNCTION platform.sync_login();
       END IF;
     END $$;`,
  );
}
