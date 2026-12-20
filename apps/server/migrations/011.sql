-- Current teaching progress is scoped to a live copy and its current submission stage.
-- Preserve older submissions and grades for explicit history reads.
create view student_progress as
select c.task,c.id item,c.stage,a.actor,a.id as copy,s.id as submission,s.version
from cases c join assignments a on a.item=c.id and a.active and a.duty='student'
left join lateral (
  select id,version from submissions where copy=a.id and stage=c.stage order by seq desc limit 1
) s on true;
create index latest_grade on grades(submission,created desc);
