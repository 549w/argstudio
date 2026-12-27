-- Use the most permissive existing open deadline so nobody loses working time.
alter table tasks add column deadline timestamptz;
update tasks t set deadline = d.due from (
  select task, case when bool_and(deadline is not null) then max(deadline) end as due
  from cases where not closed group by task
) d where t.id=d.task;
update cases c set deadline=t.deadline, epoch=c.epoch+1
from tasks t where c.task=t.id and c.deadline is distinct from t.deadline and not c.closed;
update cases c set deadline=t.deadline from tasks t where c.task=t.id and c.closed;
