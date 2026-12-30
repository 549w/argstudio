-- Task-level submission/deadline state, targeted teaching tasks and aggregated notifications
alter table tasks add column submission_closed boolean not null default false;
alter table tasks add column schedule_epoch integer not null default 0;
alter table tasks add column created_at timestamptz not null default clock_timestamp();
alter table tasks add column targeted boolean not null default false;

-- Best-effort historical task creation time: earliest accepted participation,
-- submission or revision on task copies, otherwise migration time.
update tasks t set created_at = coalesce(
  (select min(b.accepted) from acceptances b join invitations i on i.id=b.invitation where i.task=t.id),
  (select min(s.created) from submissions s join assignments a on a.id=s.copy join cases c on c.id=a.item where c.task=t.id),
  (select min(r.created) from revisions r join assignments a on a.id=r.copy join cases c on c.id=a.item where c.task=t.id),
  clock_timestamp()
);

-- Existing completed manual closes are represented at task level; expired
-- deadlines remain derivable from deadline/deadline <= now.
update tasks t set submission_closed = true
where exists (select 1 from cases c where c.task=t.id)
  and not exists (select 1 from cases c where c.task=t.id and not c.closed)
  and (t.deadline is null or t.deadline > clock_timestamp())
  and not exists (select 1 from cases c where c.task=t.id and c.current_final is not null);

update cases set closed = true where current_final is not null and not closed;

-- Aggregated notification model. Historical rows keep initiator null,
-- count=1, resolved_at null and updated=created as an honest fallback.
alter table notices add column initiator text references people;
alter table notices add column count integer not null default 1;
alter table notices add column group_key text;
alter table notices add column updated timestamptz not null default clock_timestamp();
alter table notices add column data jsonb not null default '{}'::jsonb;
alter table notices add column resolved_at timestamptz;
update notices set updated = created;

drop index if exists due_per_copy_epoch;
create unique index notices_actor_group on notices(actor, group_key) where group_key is not null;
create index notices_actor_updated on notices(actor, updated desc);

-- Visibility is checked at read time. Aggregate rows (no copy/invitation) are
-- visible to the task creator/managers, accepted participants and active
-- assignees only.
create or replace view visible_notices as
select n.* from notices n
join tasks t on t.id=n.task and not t.archived
where case
  when n.copy is not null then exists (
    select 1 from assignments a join cases c on c.id=a.item
    where a.id=n.copy and a.actor=n.actor and c.task=n.task and a.active)
  when n.invitation is not null then exists (
    select 1 from invitations i where i.id=n.invitation and i.task=n.task
    and (i.actor is null or i.actor=n.actor) and not i.revoked and i.expires>now()
    and not exists(select 1 from acceptances b where b.invitation=i.id and b.actor=n.actor and b.revoked))
  else (
    task_manager(t,n.actor)
    or exists(select 1 from acceptances b join invitations i on i.id=b.invitation
      where i.task=n.task and b.actor=n.actor and not b.revoked)
    or exists(select 1 from assignments a join cases c on c.id=a.item
      where c.task=n.task and a.actor=n.actor and a.active)
  )
end;
