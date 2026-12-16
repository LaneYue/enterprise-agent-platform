-- The scheduler stays alive to serve the admin UI during managed backups.
-- Only the operator can set the short-lived employee ingress fence.
ALTER TABLE scheduler_state ADD COLUMN IF NOT EXISTS maintenance_id uuid;
-- Only cloned personal volumes have an existing internal DSH login.
-- These values are sealed under the new deployment's own secrets.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS dsh_login text;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS dsh_setup text;

CREATE TABLE IF NOT EXISTS backup_schedule (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  daily_time text NOT NULL DEFAULT '02:00' CHECK (daily_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  next_at timestamptz,
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  CHECK (enabled=(next_at IS NOT NULL))
);
INSERT INTO backup_schedule(singleton) VALUES (true) ON CONFLICT DO NOTHING;

-- Explicitly exclude this execution journal from independent restores.
CREATE TABLE IF NOT EXISTS maintenance_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK (action IN ('backup','verify','restore')),
  actor text NOT NULL CHECK (actor IN ('admin','system')),
  archive_id uuid,
  target text,
  port integer,
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN (
    'queued','checking','pausing','paused','stopping','copying','verifying','restoring',
    'repair','success','failed','deferred')),
  reason text,
  prior_ready uuid[] NOT NULL DEFAULT '{}',
  gateway_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((phase IN ('success','failed','deferred'))=(finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_maintenance_run ON maintenance_runs((true)) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS maintenance_recent ON maintenance_runs(created_at DESC);
CREATE INDEX IF NOT EXISTS archive_checks ON maintenance_runs(archive_id,finished_at DESC);
ALTER TABLE maintenance_runs ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE maintenance_runs ADD COLUMN IF NOT EXISTS resumed_at timestamptz;
ALTER TABLE maintenance_runs ADD COLUMN IF NOT EXISTS service_check text
  CHECK (service_check IN ('pending','restored','scheduler_lost','workspace_failed','workspace_timeout'));
