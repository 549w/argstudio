-- Teaching keeps only feedback timing and process recording; old policy keys are dropped in place.
update lessons set policy =
  (policy - 'mode' - 'grading' - 'studentAI')
  || case when policy ? 'record' then '{}'::jsonb else '{"record":true}'::jsonb end
  || case when policy ? 'feedback' then '{}'::jsonb else '{"feedback":"submitted"}'::jsonb end;
-- Automatic agreement finalization records the system actor and how a decision was reached.
insert into people(id,display,wechat) values('system','系统',null) on conflict(id) do nothing;
alter table decisions add column method text not null default 'manual'
  check(method in ('manual','automatic'));
alter table decisions add column epoch integer;
