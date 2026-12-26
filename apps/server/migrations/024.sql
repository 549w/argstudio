-- Agent write previews bind target, base version and operation identity; destructive actions wait for ARG confirmation.
create table agent_previews(
  id text primary key,
  actor text not null references people,
  target_kind text not null check(target_kind in ('library','assignment')),
  target text not null,
  base_version text not null,
  request text not null,
  result jsonb not null,
  diagnostics jsonb not null default '[]',
  expires timestamptz not null,
  consumed boolean not null default false,
  created timestamptz not null default clock_timestamp()
);
create table agent_batches(
  id text primary key,
  actor text not null references people,
  operation text not null,
  preview text not null,
  target_kind text not null check(target_kind in ('library','assignment')),
  target text not null,
  base_version text not null,
  result_version text not null,
  previous jsonb not null,
  created timestamptz not null default clock_timestamp(),
  undone_at timestamptz,
  undo_version text,
  unique(actor,operation)
);
create table agent_confirmations(
  id text primary key,
  actor text not null references people,
  action text not null,
  target text not null,
  content_digest text not null,
  payload jsonb not null,
  summary jsonb not null,
  status text not null default 'pending'
    check(status in ('pending','approved','denied','applied','expired')),
  expires timestamptz not null,
  created timestamptz not null default clock_timestamp(),
  decided timestamptz,
  operation text,
  result jsonb,
  unique(actor,operation)
);
create index agent_confirmations_by_actor on agent_confirmations(actor,status,created desc);
create table agent_operations(
  actor text not null references people,
  id text not null,
  name text not null,
  request text not null,
  result jsonb not null default '{}'::jsonb,
  created timestamptz not null default clock_timestamp(),
  primary key(actor,id)
);
