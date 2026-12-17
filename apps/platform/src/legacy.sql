-- SQLite registration compares duplicates with NOCASE (ASCII only).
-- Do not change the stored spelling used for login or audit.
CREATE OR REPLACE FUNCTION public.login_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT translate($1,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')
$$;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS display_name text CHECK (length(display_name) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS legacy_tenant text,
  ADD COLUMN IF NOT EXISTS legacy_id text,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS activation_hash text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='employees'::regclass AND conname='employee_identity') THEN
    ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_login_check,
      ADD CONSTRAINT employee_identity CHECK (
        length(login) BETWEEN 1 AND 80 AND login !~ '[[:cntrl:]]' AND btrim(login)<>''
        AND (legacy_id IS NULL) = (legacy_tenant IS NULL)
        AND (legacy_id IS NOT NULL OR login ~ '^[a-z0-9][a-z0-9_-]{0,31}$'
          OR login ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
        AND must_change_password = (activation_hash IS NOT NULL)
        AND (activation_hash IS NULL OR activation_hash ~ '^[a-f0-9]{64}$'));
    ALTER TABLE invitations DROP CONSTRAINT IF EXISTS invitations_login_check,
      ADD CONSTRAINT invitation_identity CHECK (
        length(login) BETWEEN 1 AND 80 AND login !~ '[[:cntrl:]]'
        AND (login ~ '^[a-z0-9][a-z0-9_-]{0,31}$' OR login ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS employee_login_key ON employees(public.login_key(login));
CREATE UNIQUE INDEX IF NOT EXISTS invitation_login_key ON invitations(public.login_key(login));
CREATE UNIQUE INDEX IF NOT EXISTS legacy_identity ON employees(legacy_tenant,legacy_id) WHERE legacy_id IS NOT NULL;

-- Only the host imports source IDs or sets temporary credentials. The web
-- service may upgrade an unchanged legacy verifier or consume a personal code.
REVOKE INSERT ON employees FROM wt_web;
GRANT INSERT(login,password_hash) ON employees TO wt_web;
CREATE OR REPLACE FUNCTION public.replace_password(person uuid, prior text, replacement text, activation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  UPDATE public.employees SET password_hash=replacement, must_change_password=false, activation_hash=NULL
    WHERE id=person AND enabled AND password_hash=prior AND legacy_id IS NOT NULL
      AND replacement ~ '^s1:[a-f0-9]{32}:[a-f0-9]{64}$'
      AND ((must_change_password AND activation_hash=activation)
        OR (NOT must_change_password AND activation IS NULL AND prior LIKE 'pbkdf2-sha256$%'));
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.login_sessions SET revoked_at=now() WHERE owner_id=person AND revoked_at IS NULL;
  DELETE FROM public.handoffs WHERE session_id IN (SELECT id FROM public.login_sessions WHERE owner_id=person);
  INSERT INTO public.activity(owner_id,kind,outcome)
    VALUES(person,CASE WHEN activation IS NULL THEN 'password_upgraded' ELSE 'password_changed' END,'success');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.replace_password(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.replace_password(uuid,text,text,text) TO wt_web;
