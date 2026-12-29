-- Money, prices and sizes are NUMERIC (exact). They are read and written as strings.

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  address     text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Sign-In with Ethereum: single-use nonces, and sessions stored only as a hash of the token.
CREATE TABLE auth_nonces (
  nonce       text PRIMARY KEY,
  expires_at  timestamptz NOT NULL
);
CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);

-- One paper account per user. This row is also the lock for everything that changes the user's trading state.
CREATE TABLE accounts (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance      numeric NOT NULL,
  ledger_seq   integer NOT NULL DEFAULT 0,
  ledger_head  text NOT NULL
);

CREATE TABLE plans (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope       text NOT NULL CHECK (scope IN ('assistant', 'high', 'medium', 'low', 'manual')),
  settings    jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope)
);

CREATE TABLE proposals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('pending', 'blocked', 'approved', 'cancelled', 'expired')),
  source      text NOT NULL CHECK (source IN ('claude', 'rules')),
  horizon     text NOT NULL,
  order_draft jsonb NOT NULL,
  checks      jsonb NOT NULL,
  reasons     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX proposals_user ON proposals (user_id, created_at DESC);

CREATE TABLE positions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proposal_id        uuid UNIQUE REFERENCES proposals(id),
  mode               text NOT NULL CHECK (mode IN ('assistant', 'algo')),
  venue              text NOT NULL CHECK (venue IN ('paper')),
  coin               text NOT NULL,
  side               text NOT NULL CHECK (side IN ('long', 'short')),
  size               numeric NOT NULL CHECK (size > 0),
  leverage           integer NOT NULL CHECK (leverage >= 1),
  max_leverage       integer NOT NULL,
  entry_price        numeric NOT NULL,
  stop               numeric NOT NULL,
  target             numeric NOT NULL,
  margin             numeric NOT NULL,
  risk               numeric NOT NULL,
  fees               numeric NOT NULL,
  funding            numeric NOT NULL DEFAULT 0,
  score              integer,
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at          timestamptz NOT NULL DEFAULT now(),
  -- Funding has been applied for every hour up to and including this one.
  funded_until       timestamptz NOT NULL DEFAULT date_trunc('hour', now()),
  exit_price         numeric,
  close_reason       text CHECK (close_reason IN ('stop', 'target', 'manual', 'liquidation')),
  realized_pnl       numeric,
  closed_at          timestamptz
);
-- The exchange keeps one net position per market, so an account cannot hold two in the same coin.
CREATE UNIQUE INDEX positions_one_open_per_coin ON positions (user_id, coin) WHERE status = 'open';
CREATE INDEX positions_open ON positions (status) WHERE status = 'open';
CREATE INDEX positions_user ON positions (user_id, opened_at DESC);

CREATE TABLE funding_payments (
  position_id  uuid NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
  hour         timestamptz NOT NULL,
  rate         numeric NOT NULL,
  amount       numeric NOT NULL,
  PRIMARY KEY (position_id, hour)
);

-- One algo per user. The row survives restarts, so a running algo resumes by itself.
CREATE TABLE algo_runs (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- New on every start, so a scan from an earlier run can never trade for the current one.
  run_id       uuid NOT NULL DEFAULT gen_random_uuid(),
  status       text NOT NULL CHECK (status IN ('running', 'stopped', 'halted')),
  profile      text NOT NULL,
  settings     jsonb NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  halt_reason  text
);

-- Decision log. payload is the exact text that was hashed; entries are only ever read back from it.
CREATE TABLE ledger (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seq      integer NOT NULL,
  payload  text NOT NULL,
  hash     text NOT NULL,
  PRIMARY KEY (user_id, seq)
);

-- Only the instance holding the lease runs the algo loop, position tracking and funding.
CREATE TABLE job_leases (
  name        text PRIMARY KEY,
  holder      text NOT NULL,
  expires_at  timestamptz NOT NULL
);
