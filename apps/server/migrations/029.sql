alter table device_logins drop column code;
alter table tasks alter column notation drop not null;
alter table tasks add column lesson_defaults jsonb;
alter table tasks add column creator_reviews boolean not null default false;
create table task_managers(task text references tasks, actor text references people, primary key(task,actor));
insert into task_managers select id,delegate from tasks where delegate is not null and delegate<>owner_id;
create function task_manager(t tasks, who text) returns boolean language sql stable as $$
 select t.owner_id=who or exists(select from task_managers m where m.task=t.id and m.actor=who)
$$;
-- Visibility is checked at read time, including for old notifications after a revocation.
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
 else task_manager(t,n.actor) end;

alter table tasks drop column delegate;
alter table delegations rename to legacy_delegations;
update assignments set duty='annotator' where duty='student';
update invitations set duty='annotator' where duty='student';
-- Current teaching progress is scoped to a live copy and its current submission stage.
-- Preserve older submissions and grades for explicit history reads.
create or replace view student_progress as
select c.task,c.id item,c.stage,a.actor,a.id as copy,s.id as submission,s.version
from cases c join assignments a on a.item=c.id and a.active and a.duty='annotator'
left join lateral (
  select id,version from submissions where copy=a.id and stage=c.stage order by seq desc limit 1
) s on true join tasks t on t.id=c.task and t.teaching;
