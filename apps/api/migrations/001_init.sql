CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

CREATE TABLE collection_runs (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz,
  status        text NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  observations  int NOT NULL DEFAULT 0,
  error         text
);
CREATE INDEX collection_runs_provider_idx ON collection_runs (provider, started_at DESC);

-- One row per (run, provider, model, pricing type, location): the cheapest listed price and total availability.
CREATE TABLE price_observations (
  observed_at         timestamptz NOT NULL,
  provider            text NOT NULL,
  gpu_model           text NOT NULL,
  pricing_type        text NOT NULL CHECK (pricing_type IN ('on_demand', 'spot')),
  location            text NOT NULL,
  price_per_gpu_hour  numeric(12, 4) NOT NULL CHECK (price_per_gpu_hour > 0),
  available           int
);
CREATE INDEX price_observations_model_idx ON price_observations (gpu_model, pricing_type, observed_at DESC);
CREATE INDEX price_observations_provider_idx ON price_observations (provider, observed_at DESC);

-- Use TimescaleDB when the server has it; plain Postgres works the same, just without chunking.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb') THEN
    CREATE EXTENSION IF NOT EXISTS timescaledb;
    PERFORM create_hypertable('price_observations', 'observed_at', chunk_time_interval => interval '7 days', migrate_data => true);
  END IF;
END $$;

CREATE TABLE alert_rules (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id           bigint NOT NULL REFERENCES api_keys(id),
  gpu_model            text NOT NULL,
  pricing_type         text CHECK (pricing_type IN ('on_demand', 'spot')),
  max_price_per_gpu_hour numeric(12, 4) NOT NULL CHECK (max_price_per_gpu_hour > 0),
  webhook_url          text NOT NULL,
  signing_secret       text NOT NULL,
  cooldown_minutes     int NOT NULL CHECK (cooldown_minutes BETWEEN 5 AND 10080),
  last_fired_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alert_rules_model_idx ON alert_rules (gpu_model);
CREATE INDEX alert_rules_key_idx ON alert_rules (api_key_id);

CREATE TABLE alert_events (
  id           bigserial PRIMARY KEY,
  rule_id      uuid NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  fired_at     timestamptz NOT NULL DEFAULT now(),
  provider     text NOT NULL,
  location     text NOT NULL,
  price_per_gpu_hour numeric(12, 4) NOT NULL,
  status_code  int,
  error        text
);
