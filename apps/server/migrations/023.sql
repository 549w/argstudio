-- Remote MCP uses OAuth 2.1 authorization code with PKCE; tokens are stored as digests only.
create table oauth_clients(
  id text primary key,
  name text not null,
  redirect_uris text[] not null,
  created timestamptz not null default clock_timestamp()
);
create table oauth_grants(
  id text primary key,
  actor text not null references people,
  client text not null references oauth_clients,
  scope text not null,
  resource text not null,
  created timestamptz not null default clock_timestamp(),
  revoked_at timestamptz
);
create index oauth_grants_by_actor on oauth_grants(actor,created desc);
create table oauth_codes(
  digest text primary key,
  grant_id text not null references oauth_grants,
  actor text not null references people,
  client text not null references oauth_clients,
  redirect_uri text not null,
  scope text not null,
  resource text not null,
  challenge text not null,
  expires timestamptz not null,
  used boolean not null default false,
  created timestamptz not null default clock_timestamp()
);
create table oauth_tokens(
  digest text primary key,
  grant_id text not null references oauth_grants,
  actor text not null references people,
  client text not null references oauth_clients,
  kind text not null check(kind in ('access','refresh')),
  scope text not null,
  resource text not null,
  expires timestamptz not null,
  revoked boolean not null default false,
  parent text,
  created timestamptz not null default clock_timestamp()
);
create index oauth_tokens_by_grant on oauth_tokens(grant_id);
