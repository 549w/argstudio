alter table spaces add column defaults jsonb not null default '{"edit":true,"invite":true,"create":true}';
alter table tasks add column teacher text references people;
update tasks set teacher=owner_id where teaching;
