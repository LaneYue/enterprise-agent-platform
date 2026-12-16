-- Invitations are ephemeral (excluded from restores). Bind presets to
-- immutable group IDs, never names or a copy of their current privileges.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS preset_groups uuid[] NOT NULL DEFAULT '{}';

-- Resending an active invitation must preserve the assignment the operator
-- saw. A deleted group does not resolve, even after a same-name replacement.
CREATE OR REPLACE VIEW invitation_presets AS
  SELECT i.login,i.department,i.expires_at,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',g.id,'name',g.name) ORDER BY g.id)
      FROM user_groups g WHERE g.id=ANY(i.preset_groups)), '[]'::jsonb) AS groups
  FROM invitations i;

-- Activation runs through wt_web. It cannot change an invitation or write
-- memberships directly. The existing department trigger is independent.
CREATE OR REPLACE FUNCTION public.join_invited_groups()
RETURNS trigger SECURITY DEFINER LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  selected record;
BEGIN
  FOR selected IN
    SELECT g.id,g.name FROM public.invitations i
    JOIN public.user_groups g ON g.id = ANY(i.preset_groups)
    WHERE i.login=NEW.login AND i.expires_at>clock_timestamp()
    ORDER BY g.id FOR UPDATE OF g
  LOOP
    INSERT INTO public.user_group_members(group_id,owner_id) VALUES (selected.id,NEW.id);
    UPDATE public.user_groups SET revision=revision+1 WHERE id=selected.id;
    INSERT INTO public.activity(kind,owner_id,resource,source,actor,outcome)
      VALUES ('group_joined',NEW.id,selected.name,selected.id::text,'admin','success');
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.join_invited_groups() FROM PUBLIC;
CREATE OR REPLACE TRIGGER employee_join_invited_groups AFTER INSERT ON employees
  FOR EACH ROW EXECUTE FUNCTION public.join_invited_groups();
