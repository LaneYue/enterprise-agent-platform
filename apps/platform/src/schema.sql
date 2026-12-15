-- DSH owns conversations and working files. Published snapshots are separate
-- from the employee-writable home and are never overwritten.
CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login text NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  password_hash text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL UNIQUE REFERENCES employees(id),
  volume_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  volume_registered boolean NOT NULL DEFAULT false,
  provisioned boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'new' CHECK (state IN ('new','queued','starting','ready','stopped','failed')),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  operation_id uuid,
  lease_until timestamptz,
  container_id text,
  address inet,
  started_at text,
  failure text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state='ready') = (address IS NOT NULL)),
  CHECK (NOT provisioned OR volume_registered),
  CHECK (state <> 'ready' OR (container_id IS NOT NULL AND provisioned))
);

CREATE TABLE IF NOT EXISTS login_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES employees(id),
  token_hash text UNIQUE NOT NULL,
  workspace_hash text UNIQUE,
  generation integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '12 hours',
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS active_sessions_by_owner ON login_sessions(owner_id) WHERE revoked_at IS NULL;

-- Assigned only by the operator. The public service can check membership
-- on each read but may not insert or update an employee's department.
CREATE TABLE IF NOT EXISTS employee_departments (
  owner_id uuid PRIMARY KEY REFERENCES employees(id),
  department text NOT NULL CHECK(length(department) BETWEEN 1 AND 48)
);
CREATE INDEX IF NOT EXISTS department_members ON employee_departments(department,owner_id);

CREATE TABLE IF NOT EXISTS invitations (
  login text PRIMARY KEY CHECK (login ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  token_hash text UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS handoffs (
  token_hash text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES login_sessions(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '45 seconds'
);

CREATE TABLE IF NOT EXISTS activity (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  owner_id uuid REFERENCES employees(id),
  kind text NOT NULL,
  generation integer
);

CREATE TABLE IF NOT EXISTS scheduler_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  requested boolean NOT NULL DEFAULT false,
  instance uuid,
  heartbeat_at timestamptz
);
INSERT INTO scheduler_state(singleton) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS last_active_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS pulse_at timestamptz;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS runtime_busy boolean NOT NULL DEFAULT true;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS pending_at timestamptz;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS archive_pending integer NOT NULL DEFAULT 0;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS archive_error boolean NOT NULL DEFAULT false;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS sleep_until timestamptz;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS automation_at timestamptz;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS automation_key text;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS last_wake_key text;
CREATE INDEX IF NOT EXISTS due_wake ON workspaces(automation_at)
  WHERE state='stopped' AND automation_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS runtime_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  max_running integer NOT NULL DEFAULT 6 CHECK (max_running BETWEEN 1 AND 64),
  max_starting integer NOT NULL DEFAULT 3 CHECK(max_starting BETWEEN 1 AND 10),
  idle_minutes integer NOT NULL DEFAULT 120 CHECK (idle_minutes BETWEEN 1 AND 1440),
  after_hours_minutes integer NOT NULL DEFAULT 30 CHECK(after_hours_minutes BETWEEN 1 AND 1440),
  auto_sleep boolean NOT NULL DEFAULT true,
  zone text NOT NULL DEFAULT 'Asia/Shanghai',
  archive_mib integer NOT NULL DEFAULT 1024 CHECK(archive_mib BETWEEN 1 AND 102400)
);
INSERT INTO runtime_policy(singleton) VALUES(true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  generation integer NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '2 minutes'
);
CREATE INDEX IF NOT EXISTS transfers_workspace ON transfers(workspace_id,expires_at);

CREATE TABLE IF NOT EXISTS model_policy (
  owner_id uuid PRIMARY KEY REFERENCES employees(id),
  monthly_fen integer CHECK(monthly_fen BETWEEN 0 AND 100000000),
  models text NOT NULL DEFAULT 'all' CHECK(models IN ('all','flash','pro'))
);
-- Integer 1/100,000,000 CNY units keep the smallest cache-hit price exact.
CREATE TABLE IF NOT EXISTS model_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES employees(id),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  generation integer NOT NULL,
  model text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  input_tokens integer NOT NULL DEFAULT 0,
  cached_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  estimate bigint NOT NULL DEFAULT 0,
  reserved bigint NOT NULL DEFAULT 0,
  http_status integer,
  outcome text NOT NULL CHECK(outcome IN ('pending','success','error','incomplete','limited')),
  peak boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_by_owner ON model_usage(owner_id,started_at);

CREATE TABLE IF NOT EXISTS file_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES employees(id),
  kind text NOT NULL CHECK(kind IN ('original','result')),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 255),
  source text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 0 AND 67108864),
  bytes bytea NOT NULL CHECK(octet_length(bytes)=size_bytes),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,kind,source),
  UNIQUE(owner_id,kind,name,revision)
);
CREATE INDEX IF NOT EXISTS files_by_owner ON file_versions(owner_id,created_at DESC,id);
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS batch text;
ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS batch_size integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS files_by_batch ON file_versions(owner_id,batch);

CREATE TABLE IF NOT EXISTS admin_tickets (
  hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes'
);

-- Personal skill definitions are immutable. Sharing publishes a particular
-- revision; later edits never change what another employee already reviewed.
CREATE TABLE IF NOT EXISTS personal_skills (
  owner_id uuid NOT NULL REFERENCES employees(id),
  name text NOT NULL CHECK (name ~ '^my-[a-z0-9]+(-[a-z0-9]+)*$' AND length(name)<=58),
  revision integer NOT NULL CHECK(revision>0),
  enabled boolean NOT NULL DEFAULT true,
  deleted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,name)
);
CREATE TABLE IF NOT EXISTS skill_versions (
  owner_id uuid NOT NULL,
  name text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 50),
  description text NOT NULL CHECK(length(description) BETWEEN 1 AND 300),
  content text NOT NULL CHECK(length(content) BETWEEN 1 AND 12000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,name,revision),
  FOREIGN KEY(owner_id,name) REFERENCES personal_skills(owner_id,name)
);
CREATE TABLE IF NOT EXISTS skill_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  name text NOT NULL,
  revision integer NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','revoked','cancelled')),
  shared_name text CHECK(shared_name ~ '^team-[a-z0-9]+(-[a-z0-9]+)*$' AND length(shared_name)<=63),
  audience uuid[],
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  FOREIGN KEY(owner_id,name,revision) REFERENCES skill_versions(owner_id,name,revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_pending_skill ON skill_reviews(owner_id,name) WHERE state='pending';
CREATE UNIQUE INDEX IF NOT EXISTS unique_shared_skill ON skill_reviews(shared_name) WHERE state='approved';
CREATE UNIQUE INDEX IF NOT EXISTS active_publication ON skill_reviews(owner_id,name) WHERE state='approved';
ALTER TABLE skill_reviews ADD COLUMN IF NOT EXISTS department text
  CHECK (department IS NULL OR (length(department) BETWEEN 1 AND 48 AND audience IS NOT NULL AND cardinality(audience)=0));

-- The public service may withdraw an undecided submission. It cannot
-- approve it, change the audience or edit a published revision.
DROP FUNCTION IF EXISTS public.withdraw_skill_request(uuid,text);
CREATE OR REPLACE FUNCTION public.withdraw_skill_request(person uuid, skill text, request_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  UPDATE public.skill_reviews SET state='cancelled',decided_at=now()
    WHERE id=request_id AND owner_id=person AND name=skill AND state='pending';
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.withdraw_skill_request(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.withdraw_skill_request(uuid,text,uuid) TO wt_web;

-- Operator-published read-only snapshots. A grant refers to one revision.
-- No database credentials or arbitrary SQL are passed to an employee.
CREATE TABLE IF NOT EXISTS data_views (
  name text PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9_]{0,31}$'),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 48),
  description text NOT NULL CHECK(length(description) BETWEEN 1 AND 240),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  fields text[] NOT NULL,
  records jsonb NOT NULL CHECK(jsonb_typeof(records)='array'),
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS data_grants (
  owner_id uuid NOT NULL REFERENCES employees(id),
  name text NOT NULL REFERENCES data_views(name),
  revision integer NOT NULL CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,name)
);
ALTER TABLE activity ADD COLUMN IF NOT EXISTS resource text;

-- The public gateway cannot register a Docker volume or publish a route.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO wt_web;
GRANT SELECT, INSERT ON employees TO wt_web;
GRANT SELECT ON employee_departments TO wt_web;
GRANT SELECT, INSERT (owner_id), UPDATE (state, generation, operation_id, updated_at, failure) ON workspaces TO wt_web;
GRANT SELECT, INSERT, UPDATE ON login_sessions TO wt_web;
GRANT SELECT, DELETE ON invitations TO wt_web;
GRANT SELECT, INSERT, DELETE ON handoffs TO wt_web;
GRANT INSERT ON activity TO wt_web;
GRANT SELECT ON scheduler_state TO wt_web;
GRANT UPDATE(last_active_at,pulse_at,runtime_busy,pending_at,archive_pending,archive_error) ON workspaces TO wt_web;
GRANT UPDATE(automation_at,automation_key) ON workspaces TO wt_web;
GRANT SELECT ON runtime_policy TO wt_web;
GRANT INSERT,SELECT,UPDATE,DELETE ON transfers TO wt_web;
GRANT SELECT,INSERT ON file_versions TO wt_web;
GRANT SELECT,INSERT,UPDATE ON personal_skills TO wt_web;
GRANT SELECT,INSERT ON skill_versions TO wt_web;
GRANT SELECT,INSERT(owner_id,name,revision) ON skill_reviews TO wt_web;
GRANT SELECT ON data_views,data_grants TO wt_web;
