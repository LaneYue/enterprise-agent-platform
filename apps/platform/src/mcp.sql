-- Service configuration and published tool metadata have separate lifetimes.
-- version guards edits; revision identifies the tool catalog used by grants.
CREATE TABLE IF NOT EXISTS mcp_services (
  id text PRIMARY KEY CHECK(id ~ '^[a-z][a-z0-9_]{0,23}$'),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 48),
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  enabled boolean NOT NULL DEFAULT true,
  checked_at timestamptz,
  status text NOT NULL CHECK(status IN ('connected','failed','changed','unconfigured'))
);

-- Only sealed connection details live here. This table is excluded from dumps.
CREATE TABLE IF NOT EXISTS mcp_connections (
  id text PRIMARY KEY REFERENCES mcp_services(id),
  config text NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_tools (
  service_id text NOT NULL REFERENCES mcp_services(id),
  name text NOT NULL CHECK(name ~ '^[a-zA-Z0-9_.-]{1,128}$'),
  alias text UNIQUE NOT NULL CHECK(alias ~ '^x-[a-zA-Z0-9_-]{1,46}$'),
  description text NOT NULL,
  input_schema jsonb NOT NULL CHECK(jsonb_typeof(input_schema)='object'),
  PRIMARY KEY(service_id,name)
);

-- A stopped service or an independently restored deployment cannot publish
-- tools. A temporary network failure still permits a later authorized retry.
CREATE OR REPLACE VIEW mcp_catalog AS
  SELECT s.id||'/'||t.name AS resource,s.revision,s.title||' · '||t.name AS title,
    (s.enabled AND c.id IS NOT NULL AND s.status IN ('connected','failed')) AS enabled
  FROM mcp_services s JOIN mcp_tools t ON t.service_id=s.id
  LEFT JOIN mcp_connections c ON c.id=s.id;

GRANT SELECT ON mcp_services,mcp_connections,mcp_tools,mcp_catalog TO wt_web;
GRANT UPDATE(checked_at,status) ON mcp_services TO wt_web;
