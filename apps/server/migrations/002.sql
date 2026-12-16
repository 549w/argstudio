alter table decisions add column agreement jsonb;
alter table revisions add column phase text;
update revisions r set phase=c.stage from assignments a join cases c on c.id=a.item where a.id=r.copy;
alter table cases add column starting_point jsonb;
create table reviews(id text primary key, item text references cases, actor text references people, category text not null,
  reason text not null, targets text[] not null, created timestamptz default clock_timestamp());
