-- Identity and spaces
create table people(id text primary key, display text not null, wechat text unique);
create table sessions(digest text primary key, actor text not null references people, expires timestamptz not null);
create table spaces(id text primary key, title text not null, owner_id text not null references people);
create table members(space text references spaces, actor text references people, admin boolean not null default false,
  rights jsonb not null default '{"edit":true,"invite":true,"create":true}', active boolean not null default true, primary key(space,actor));
create table join_codes(id text primary key, space text not null references spaces, actor text not null references people,
  sender text not null references people, expires timestamptz not null, used boolean default false);
-- Immutable document snapshots and library heads
create table notations(id text primary key, publisher text references people, spec jsonb not null, unique(publisher,id));
create table library(id text primary key, owner_id text not null references people, space text references spaces, head text not null, origin jsonb);
create table revisions(copy text, id text, parent text, author text not null references people,
  body jsonb not null, created timestamptz not null default clock_timestamp(), primary key(copy,id),
  foreign key(copy,parent) references revisions(copy,id));
alter table library add foreign key(id,head) references revisions(copy,id);
-- A task contains independently closable cases. Its published prompts never reference a mutable library head.
create table tasks(id text primary key, title text not null, owner_id text not null references people, space text references spaces,
  workflow boolean not null, teaching boolean not null, notation jsonb not null);
create table cases(id text primary key, task text not null references tasks, question jsonb not null, origin jsonb,
  stage text not null, deadline timestamptz, closed boolean not null default false, epoch int not null default 0, current_final text);
create table invitations(id text primary key, item text not null references cases, actor text not null references people,
  sender text not null references people, duty text not null, expires timestamptz not null, revoked boolean not null default false,
  copy text not null unique);
create table assignments(id text primary key references invitations(copy), item text not null references cases,
  actor text not null references people, duty text not null, head text not null, active boolean not null default true,
  foreign key(id,head) references revisions(copy,id));
create unique index unique_active on assignments(item,actor) where active;
create table submissions(id text primary key, copy text not null references assignments, version text not null, stage text not null,
  created timestamptz not null default clock_timestamp(), seq bigint generated always as identity unique,
  foreign key(copy,version) references revisions(copy,id));
create table decisions(id text primary key, item text not null references cases, stage text not null, reviewer text not null references people,
  reviewed text[] not null, result jsonb not null, reason text not null, previous text references decisions,
  created timestamptz not null default clock_timestamp());
alter table cases add foreign key(current_final) references decisions;
create table operations(actor text references people, id text, request text not null, copy text references assignments, result jsonb not null, primary key(actor,id));
-- Notifications are committed with the corresponding change.
create table notices(id text primary key, actor text not null references people, task text not null references tasks,
  copy text references assignments, kind text not null, seen boolean not null default false, created timestamptz not null default clock_timestamp(),
  delivery text not null default 'pending');
create table subscriptions(actor text primary key references people, allowed boolean not null);
-- Teaching owns all answers and feedback.
create table lessons(item text primary key references cases, answer jsonb not null, policy jsonb not null, released boolean not null default false);
create table grades(id text primary key, submission text not null references submissions, report jsonb not null,
  by_actor text not null references people, created timestamptz default clock_timestamp());
create table events(copy text references assignments, seq integer, at_ms bigint not null, action jsonb not null, primary key(copy,seq));
create table exports(id text primary key, actor text not null references people, manifest jsonb not null, state text not null, payload bytea,
  created timestamptz default clock_timestamp());
create table downloads(job text references exports, actor text references people, created timestamptz default clock_timestamp());
create index by_actor on assignments(actor,item);
create index by_copy on submissions(copy,stage,seq desc);
create index by_task on cases(task);
create index by_receiver on notices(actor,created);
