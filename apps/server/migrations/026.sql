-- Bind agent previews, batches and confirmations to the OAuth client and grant
-- that created them so one connected app cannot consume another app's work.
alter table agent_previews add column client text references oauth_clients;
alter table agent_previews add column grant_id text references oauth_grants;
alter table agent_batches add column client text references oauth_clients;
alter table agent_batches add column grant_id text references oauth_grants;
alter table agent_confirmations add column client text references oauth_clients;
alter table agent_confirmations add column grant_id text references oauth_grants;
alter table agent_confirmations add column summary_client text;
alter table agent_operations add column client text references oauth_clients;
alter table agent_operations add column grant_id text references oauth_grants;

alter table agent_batches drop constraint if exists agent_batches_actor_operation_key;
alter table agent_confirmations drop constraint if exists agent_confirmations_actor_operation_key;
create unique index agent_batches_by_app
  on agent_batches(actor,client,grant_id,operation)
  where client is not null and grant_id is not null;
create unique index agent_confirmations_pending_by_app
  on agent_confirmations(actor,client,grant_id,operation)
  where status='pending' and client is not null and grant_id is not null;
create index agent_previews_by_target on agent_previews(actor,target_kind,target,created desc);
create index agent_batches_by_target on agent_batches(actor,target_kind,target,created desc);

-- Teaching process-recording policy history. Existing lessons start as a
-- single interval covering their stored policy so legal history is preserved.
create table lesson_policy_history(
  item text not null references cases,
  changed timestamptz not null default clock_timestamp(),
  feedback text not null,
  record boolean not null,
  primary key(item,changed)
);
insert into lesson_policy_history(item,changed,feedback,record)
select item, '-infinity'::timestamptz, policy->>'feedback', coalesce((policy->>'record')::boolean,true)
from lessons;

-- Share scenes are created for the creator's share page without forcing an
-- open invitation; copied links still point to a real invitation.
alter table share_codes alter column invitation drop not null;
alter table share_codes add column open_invitation boolean not null default false;

create index oauth_tokens_parent on oauth_tokens(parent);
