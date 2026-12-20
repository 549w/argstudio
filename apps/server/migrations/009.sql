-- Visibility is checked at read time, including for old notifications after a revocation.
create view visible_notices as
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
 else n.actor=t.owner_id or n.actor=t.teacher or n.actor=t.delegate end;
create index active_by_item on assignments(item, duty, actor) where active;
create index allocation_by_copy on allocations(copy);
