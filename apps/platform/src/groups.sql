-- A department is the existing employee attribute. A project group has a
-- durable identity independent of its name and can span many departments.
CREATE TABLE IF NOT EXISTS user_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL CHECK(length(name) BETWEEN 1 AND 48),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0)
);
CREATE TABLE IF NOT EXISTS user_group_members (
  group_id uuid NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES employees(id),
  PRIMARY KEY(group_id,owner_id)
);
CREATE INDEX IF NOT EXISTS group_lookup ON user_group_members(owner_id,group_id);

-- Department labels are reusable. Bind a grant preview to this particular
-- department even if a replacement has the same name and members.
ALTER TABLE departments ADD COLUMN IF NOT EXISTS grant_identity uuid NOT NULL DEFAULT gen_random_uuid();

-- Preserve each authorization path. Direct data access still comes from
-- data_grants, so changing a personal grant cannot affect a group grant.
CREATE TABLE IF NOT EXISTS resource_grants (
  kind text NOT NULL CHECK(kind IN ('skill','data','mcp')),
  resource text NOT NULL CHECK(length(resource) BETWEEN 1 AND 200),
  revision integer NOT NULL CHECK(revision>0),
  scope_kind text NOT NULL CHECK(scope_kind IN ('all','person','department','group')),
  employee_id uuid REFERENCES employees(id),
  group_id uuid REFERENCES user_groups(id) ON DELETE CASCADE,
  department text REFERENCES departments(name) ON UPDATE CASCADE ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((scope_kind='person')=(employee_id IS NOT NULL)),
  CHECK ((scope_kind='group')=(group_id IS NOT NULL)),
  CHECK ((scope_kind='department')=(department IS NOT NULL)),
  CHECK (kind<>'data' OR scope_kind<>'person'),
  UNIQUE NULLS NOT DISTINCT(kind,resource,revision,scope_kind,employee_id,group_id,department)
);
CREATE INDEX IF NOT EXISTS resource_by_group ON resource_grants(group_id) WHERE group_id IS NOT NULL;
-- Build before importing legacy grants, which can queue deferred FK checks.
CREATE UNIQUE INDEX IF NOT EXISTS enterprise_skill_per_scope
  ON resource_grants(resource,scope_kind,employee_id,group_id,department) NULLS NOT DISTINCT
  WHERE kind='skill' AND resource LIKE 'org-%';

-- The route binding changes when an endpoint, protocol, model or limits
-- are retired. A key rotation leaves the binding and model grants intact.
ALTER TABLE resource_grants DROP CONSTRAINT IF EXISTS resource_grants_kind_check;
ALTER TABLE resource_grants ADD CONSTRAINT resource_grants_kind_check
  CHECK(kind IN ('skill','data','mcp','model','app'));
-- A new assignment of the same app must not inherit an old delivery receipt.
ALTER TABLE resource_grants ADD COLUMN IF NOT EXISTS assignment_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE SEQUENCE IF NOT EXISTS model_choice_order;
ALTER TABLE resource_grants ADD COLUMN IF NOT EXISTS preferred_order bigint
  CHECK(preferred_order IS NULL OR kind='model');
CREATE UNIQUE INDEX IF NOT EXISTS one_route_default
  ON resource_grants(scope_kind,employee_id,group_id,department) NULLS NOT DISTINCT
  WHERE preferred_order IS NOT NULL;
CREATE TABLE IF NOT EXISTS imported_model_grants (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  fingerprint text NOT NULL
);

-- Append the non-sensitive Pi capabilities after the original columns so
-- CREATE OR REPLACE upgrades dependent views without retiring any grants.
-- Keep legacy pricing out of both selectors. Only the admin API reads
-- endpoints and header names; credentials stay in the owner-only table.
CREATE OR REPLACE VIEW managed_models AS
  SELECT p.binding,p.label,p.protocol,spec->>'id' AS id,spec->>'name' AS name,
    (spec->>'contextWindow')::integer AS "contextWindow",(spec->>'maxTokens')::integer AS "maxTokens",
    p.binding::text||'/'||(spec->>'id') AS resource,p.enabled AND s.provider_id IS NOT NULL AS enabled,
    p.config AS route_config,spec-'prices'-'pricing' AS model_spec
  FROM model_providers p LEFT JOIN model_secrets s ON p.id=s.provider_id
  CROSS JOIN LATERAL jsonb_array_elements(p.models) AS m(spec);

-- Import previous approvals once. Keep their audience available on rollback.
-- The compatibility projection is narrowed on withdrawal, never widened
-- by a group assignment. An older gateway can still only see older scopes.
ALTER TABLE skill_reviews ADD COLUMN IF NOT EXISTS scope_managed boolean NOT NULL DEFAULT false;
INSERT INTO resource_grants(kind,resource,revision,scope_kind,department)
  SELECT 'skill',id::text,revision,'department',department FROM skill_reviews
  WHERE state='approved' AND NOT scope_managed AND department IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO resource_grants(kind,resource,revision,scope_kind)
  SELECT 'skill',id::text,revision,'all' FROM skill_reviews
  WHERE state='approved' AND NOT scope_managed AND audience IS NULL AND department IS NULL ON CONFLICT DO NOTHING;
INSERT INTO resource_grants(kind,resource,revision,scope_kind,employee_id)
  SELECT 'skill',r.id::text,r.revision,'person',e.id FROM skill_reviews r
  JOIN employees e ON e.id=ANY(r.audience)
  WHERE r.state='approved' AND NOT r.scope_managed AND r.department IS NULL ON CONFLICT DO NOTHING;
UPDATE skill_reviews SET scope_managed=true WHERE state='approved' AND NOT scope_managed;

CREATE TABLE IF NOT EXISTS enterprise_skills (
  name text NOT NULL CHECK(name ~ '^org-[a-z0-9]+(-[a-z0-9]+)*$'),
  revision integer NOT NULL CHECK(revision>0),
  title text NOT NULL,
  description text NOT NULL,
  content text NOT NULL,
  digest text NOT NULL,
  files jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(name,revision)
);
GRANT SELECT ON enterprise_skills TO wt_web;

-- Only the administrator publishes versions. These tables contain public
-- application settings, never an employee's account or OAuth state.
CREATE TABLE IF NOT EXISTS app_releases (
  app_id text NOT NULL CHECK(app_id ~ '^[a-z][a-z0-9-]{1,19}$'),
  revision integer NOT NULL CHECK(revision>0),
  manifest jsonb NOT NULL,
  digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
  archive bytea CHECK(octet_length(archive)<=1048576),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(app_id,revision)
);
CREATE TABLE IF NOT EXISTS managed_apps (
  app_id text PRIMARY KEY,
  revision integer NOT NULL,
  previous integer,
  enabled boolean NOT NULL,
  publication uuid NOT NULL DEFAULT gen_random_uuid(),
  FOREIGN KEY(app_id,revision) REFERENCES app_releases,
  FOREIGN KEY(app_id,previous) REFERENCES app_releases
);
CREATE TABLE IF NOT EXISTS app_receipts (
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  app_id text NOT NULL REFERENCES managed_apps,
  generation integer NOT NULL,
  target text NOT NULL,
  applied integer,
  failure text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,app_id),
  FOREIGN KEY(app_id,applied) REFERENCES app_releases
);
GRANT SELECT,INSERT,UPDATE,DELETE ON app_receipts TO wt_web;

-- Read only metadata when computing/displaying authorizations. A team skill
-- is identified by the approved request UUID (not the reusable command).
CREATE OR REPLACE VIEW resource_catalog AS
  SELECT 'data'::text AS kind,name AS resource,revision,title,true AS enabled FROM data_views
  UNION ALL
  SELECT 'skill',r.id::text,r.revision,v.title||' /'||r.shared_name,true
    FROM skill_reviews r JOIN skill_versions v USING(owner_id,name,revision) WHERE r.state='approved'
  UNION ALL
  SELECT 'skill',name,revision,title||' /'||name,true FROM enterprise_skills
  UNION ALL
  SELECT 'mcp',resource,revision,title,enabled FROM mcp_catalog
  UNION ALL
  SELECT 'app',app_id,revision,manifest->>'title',enabled FROM managed_apps
    JOIN app_releases USING(app_id,revision)
  UNION ALL
  SELECT 'model',resource,1,label||' · '||name,enabled FROM managed_models;

CREATE OR REPLACE VIEW resource_scopes AS
  SELECT c.*,g.scope_kind,COALESCE(e.login,g.department,g.group_id::text,'') AS scope_id,
    CASE g.scope_kind WHEN 'all' THEN '全体员工' WHEN 'person' THEN '个人直授'
      WHEN 'department' THEN '部门 · '||g.department ELSE '用户组 · '||u.name END AS source
  FROM resource_grants g JOIN resource_catalog c USING(kind,resource,revision)
  LEFT JOIN employees e ON e.id=g.employee_id
  LEFT JOIN user_groups u ON u.id=g.group_id
  UNION ALL
  SELECT 'data',g.name,g.revision,v.title,true,'person',e.login,'个人直授'
    FROM data_grants g JOIN data_views v USING(name,revision) JOIN employees e ON e.id=g.owner_id;

-- Discovery and invocation must agree even after transfers, group deletion
-- or service disablement. There is one row per remaining authorization.
CREATE OR REPLACE VIEW effective_grants AS
  SELECT e.id AS owner_id,s.kind,s.resource,s.revision,s.source,s.scope_kind,s.scope_id,s.title
  FROM (
    SELECT id AS owner_id,'person'::text AS scope_kind,login AS scope_id FROM employees
    UNION ALL SELECT id,'all','' FROM employees
    UNION ALL SELECT owner_id,'department',department FROM employee_departments
    UNION ALL SELECT owner_id,'group',group_id::text FROM user_group_members
  ) member JOIN employees e ON e.id=member.owner_id
    JOIN resource_scopes s USING(scope_kind,scope_id)
  WHERE e.enabled AND s.enabled;
GRANT SELECT ON effective_grants TO wt_web;

-- One target per employee, regardless of how many active scopes apply.
-- Changing the release or the grant set invalidates delayed confirmations.
CREATE OR REPLACE VIEW app_targets AS
  SELECT a.owner_id,m.app_id,m.revision,m.previous,
    encode(sha256(convert_to(m.publication::text||string_agg(g.assignment_id::text,',' ORDER BY g.assignment_id),'UTF8')),'hex') AS target
  FROM effective_grants a JOIN managed_apps m ON a.resource=m.app_id AND m.revision=a.revision
  JOIN resource_grants g ON g.kind='app' AND g.resource=m.app_id AND g.revision=m.revision
    AND a.scope_kind=g.scope_kind AND (g.scope_kind='all' OR g.employee_id=a.owner_id
      OR g.group_id::text=a.scope_id OR g.department=a.scope_id)
  WHERE a.kind='app' AND m.enabled GROUP BY a.owner_id,m.app_id;
GRANT SELECT ON app_targets, app_releases TO wt_web;

-- Keep the choice on the granting scope. Membership, service and account
-- changes take effect on the next read without copying grants per employee.
CREATE OR REPLACE VIEW model_scope_defaults AS
  SELECT g.scope_kind,COALESCE(e.login,g.department,g.group_id::text,'') AS scope_id,
    g.resource,g.preferred_order
  FROM resource_grants g LEFT JOIN employees e ON e.id=g.employee_id
  WHERE g.kind='model' AND g.preferred_order IS NOT NULL;
CREATE OR REPLACE VIEW effective_models AS
  SELECT a.owner_id,a.source,a.scope_kind,a.scope_id,m.binding,m.label,m.protocol,m.id,m.name,
    m."contextWindow",m."maxTokens",m.resource,m.enabled,d.preferred_order,
    CASE a.scope_kind WHEN 'person' THEN 4 WHEN 'group' THEN 3 WHEN 'department' THEN 2 ELSE 1 END AS priority,
    m.route_config,m.model_spec
  FROM effective_grants a JOIN managed_models m ON a.resource=m.resource
  LEFT JOIN model_scope_defaults d ON a.scope_kind=d.scope_kind AND a.scope_id=d.scope_id AND a.resource=d.resource
  WHERE a.kind='model' AND m.enabled;
REVOKE ALL ON effective_models FROM wt_web;

-- Retire old assignments in the same transaction as the provider change.
-- Turning a service off temporarily keeps the assignments for reactivation.
CREATE OR REPLACE FUNCTION retire_provider_models()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.binding=NEW.binding THEN RETURN NEW; END IF;
  INSERT INTO public.activity(owner_id,kind,resource,actor,source,outcome)
    SELECT e.id,'resource_revoked','model/'||s.resource||'@1','admin',
      s.source||CASE WHEN s.scope_kind='group' THEN ' · '||s.scope_id ELSE '' END,'success'
    FROM public.resource_scopes s LEFT JOIN public.employees e ON s.scope_kind='person' AND s.scope_id=e.login
    WHERE s.kind='model' AND split_part(s.resource,'/',1)=OLD.binding::text;
  DELETE FROM public.resource_grants WHERE kind='model' AND split_part(resource,'/',1)=OLD.binding::text;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER old_provider_scopes BEFORE UPDATE OF binding OR DELETE ON model_providers
  FOR EACH ROW EXECUTE FUNCTION retire_provider_models();

-- Snapshot the old scope labels before replacing the live catalog entry.
-- The same behavior applies to CLI table updates and to the admin UI.
CREATE OR REPLACE FUNCTION purge_old_resource_scopes()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  old_kind text;
  old_resource text;
BEGIN
  IF TG_TABLE_NAME='skill_reviews' THEN
    old_kind:='skill';
    old_resource:=OLD.id::text;
  ELSE
    IF TG_OP='UPDATE' AND OLD.revision=NEW.revision THEN RETURN NEW; END IF;
    old_kind:='data';
    old_resource:=OLD.name;
  END IF;
  INSERT INTO public.activity(owner_id,kind,resource,actor,source,outcome)
    SELECT e.id,'resource_revoked',s.kind||'/'||s.resource||'@'||s.revision,'admin',
      s.source||CASE WHEN s.scope_kind='group' THEN ' · '||s.scope_id ELSE '' END,'success'
    FROM public.resource_scopes s LEFT JOIN public.employees e ON s.scope_kind='person' AND s.scope_id=e.login
    WHERE s.kind=old_kind AND s.resource=old_resource AND s.revision=OLD.revision;
  DELETE FROM public.resource_grants WHERE kind=old_kind AND resource=old_resource AND revision=OLD.revision;
  IF old_kind='data' THEN
    DELETE FROM public.data_grants WHERE name=old_resource AND revision=OLD.revision;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER old_data_scopes BEFORE UPDATE OF revision OR DELETE ON data_views
  FOR EACH ROW EXECUTE FUNCTION purge_old_resource_scopes();
CREATE OR REPLACE TRIGGER old_skill_scopes BEFORE UPDATE OF state ON skill_reviews
  FOR EACH ROW WHEN (OLD.state='approved' AND NEW.state<>'approved')
  EXECUTE FUNCTION purge_old_resource_scopes();
