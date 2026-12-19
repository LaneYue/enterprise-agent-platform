-- Only the host (wt_owner) can manage organization, routing and secrets.
-- The existing web role keeps its restricted column grants.
ALTER TABLE activity ADD COLUMN IF NOT EXISTS actor text;
ALTER TABLE activity ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE activity ADD COLUMN IF NOT EXISTS outcome text;
CREATE INDEX IF NOT EXISTS activity_lookup ON activity(occurred_at DESC,seq DESC);
CREATE INDEX IF NOT EXISTS activity_by_kind ON activity(kind,seq DESC);
CREATE TABLE IF NOT EXISTS departments (
  name text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 48)
);
INSERT INTO departments(name)
  SELECT department FROM employee_departments UNION
  SELECT department FROM skill_reviews WHERE department IS NOT NULL AND state='approved'
  ON CONFLICT DO NOTHING;

-- The invitation alone carries the operator's department choice. No
-- employee input or additional INSERT grant on memberships is needed.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS department text
  REFERENCES departments(name) ON UPDATE CASCADE ON DELETE SET NULL;
CREATE OR REPLACE FUNCTION public.assign_invited_department()
RETURNS trigger SECURITY DEFINER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.employee_departments(owner_id,department)
    SELECT NEW.id,department FROM public.invitations
    WHERE login=NEW.login AND department IS NOT NULL AND expires_at>clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.assign_invited_department() FROM PUBLIC;
CREATE OR REPLACE TRIGGER employee_activated AFTER INSERT ON employees
  FOR EACH ROW EXECUTE FUNCTION public.assign_invited_department();

CREATE TABLE IF NOT EXISTS model_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  binding uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  label text UNIQUE NOT NULL,
  protocol text NOT NULL CHECK(protocol IN ('anthropic-messages','openai-completions')),
  endpoint text NOT NULL,
  models jsonb NOT NULL,
  default_model text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  tested_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS model_secrets (
  provider_id uuid PRIMARY KEY REFERENCES model_providers(id) ON DELETE CASCADE,
  sealed text NOT NULL
);
-- Existing model entries already contain the mandatory Pi model fields.
-- Optional capabilities inherit the adapter defaults until configured.
ALTER TABLE model_providers ADD COLUMN IF NOT EXISTS config jsonb NOT NULL DEFAULT '{}';
ALTER TABLE model_providers ADD COLUMN IF NOT EXISTS header_names text[] NOT NULL DEFAULT '{}';
ALTER TABLE model_secrets ADD COLUMN IF NOT EXISTS sealed_headers text;
-- Only names explicitly classified by an administrator can skip echo checks.
ALTER TABLE model_secrets ADD COLUMN IF NOT EXISTS ordinary_headers text[] NOT NULL DEFAULT '{}';
-- Keep legacy monetary data for rollback. New requests omit these columns.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='model_usage'::regclass AND attname='peak' AND attnotnull) THEN
    ALTER TABLE model_usage ALTER COLUMN peak DROP NOT NULL,
      ALTER COLUMN estimate DROP NOT NULL, ALTER COLUMN estimate DROP DEFAULT,
      ALTER COLUMN reserved DROP NOT NULL, ALTER COLUMN reserved DROP DEFAULT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='model_policy'::regclass AND attname='paused') THEN
    ALTER TABLE model_policy ADD COLUMN paused boolean NOT NULL DEFAULT false;
    -- Zero explicitly meant "pause calls" in the older UI. Preserve only
    -- that existing state. Positive or unset amounts never disable access.
    UPDATE model_policy SET paused=true WHERE monthly_fen=0;
  END IF;
END $$;
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS provider_id uuid;
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS provider_name text NOT NULL DEFAULT 'DeepSeek';
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS protocol text NOT NULL DEFAULT 'anthropic-messages';
CREATE INDEX IF NOT EXISTS model_usage_ledger ON model_usage(started_at DESC,id);
CREATE INDEX IF NOT EXISTS model_usage_provider ON model_usage(provider_id,model,started_at DESC);
