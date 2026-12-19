-- Existing notes have at least one submission in the original stage.
alter table reviews add column stage text;
update reviews r set stage=s.stage from submissions s where s.id=r.targets[1];
alter table reviews alter column stage set not null;
alter table reviews add column anchors jsonb not null default '[]';
alter table reviews add column outcome text not null default 'comment'
  check(outcome in ('comment','approved','changes','disputed','resolved'));
alter table reviews add column resolves text unique references reviews(id);
alter table reviews add constraint review_resolution check ((outcome='resolved')=(resolves is not null));
create index reviews_by_case on reviews(item,created);
create index decisions_by_case on decisions(item,created);
