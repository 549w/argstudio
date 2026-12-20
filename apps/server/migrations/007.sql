-- Preserve original provenance without granting personal access to legacy shared material.
update library set origin=origin-'space' where origin ? 'space';
alter table library rename column space to legacy_collection;
alter table library drop constraint library_space_fkey;
update assignments a set active=false from cases c join tasks t on c.task=t.id
 where c.id=a.item and t.space is not null and not exists
 (select from members m where m.space=t.space and m.actor=a.actor and m.active);
update invitations i set revoked=true from cases c join tasks t on c.task=t.id
 where c.id=i.item and t.space is not null and not exists
 (select from members m where m.space=t.space and m.actor=i.actor and m.active);
alter table tasks add column archived boolean not null default false;
update tasks t set archived=true where space is not null and not exists
 (select from members m where m.space=t.space and m.actor=t.owner_id and m.active);
alter table tasks drop column space;
alter table tasks add column delegate text references people;
drop table join_codes, members, spaces;

alter table invitations add column task text references tasks;
update invitations i set task=c.task from cases c where i.item=c.id;
alter table invitations alter column task set not null;
alter table invitations alter column actor drop not null;
alter table invitations alter column item drop not null;
alter table invitations add column restricted boolean not null default false;
alter table invitations rename column copy to initial_copy;
alter table invitations alter column initial_copy drop not null;
alter table assignments drop constraint assignments_id_fkey;
drop index unique_active;
create unique index unique_active on assignments(item,actor,duty) where active;
alter table assignments add column sender text references people;
update assignments a set sender=i.sender from invitations i where i.initial_copy=a.id;
alter table assignments alter column sender set not null;

create table acceptances(invitation text references invitations, actor text references people,
 accepted timestamptz default clock_timestamp(), revoked boolean not null default false, primary key(invitation,actor));
create table allocations(invitation text, actor text, copy text references assignments,
 primary key(invitation,actor,copy), foreign key(invitation,actor) references acceptances);
insert into acceptances(invitation,actor,revoked)
 select i.id,a.actor,not a.active from assignments a join invitations i on a.id=i.initial_copy;
insert into allocations select i.id,a.actor,a.id from assignments a join invitations i on a.id=i.initial_copy;
create index accepted_by on acceptances(actor);
create index invites_by_task on invitations(task);
alter table notices add column invitation text references invitations;
create table delegations(owner_id text references people, actor text references people,
 create_task boolean not null, upload boolean not null, labels boolean not null,primary key(owner_id,actor));
create table rosters(id text primary key,teacher text not null references people,title text not null,entries jsonb not null);
-- Prevent two concurrent first uses from assigning different meanings to a version.
create table notation_versions(id text primary key,spec jsonb not null);
insert into notation_versions select id,spec from notations;
insert into notation_versions
 select spec->>'version',spec from (
 select body->'notation' spec from revisions union select notation from tasks
 ) n order by spec on conflict do nothing;
alter table cases add column last_close integer;
