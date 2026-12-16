alter table cases add column reminded_epoch integer;
alter table notices add column attempts integer not null default 0;
alter table notices add column next_try timestamptz not null default now();
create index pending_notice on notices(next_try) where delivery='pending';
create table uploads(id text primary key,actor text not null references people,name text not null,content bytea not null,created timestamptz not null default clock_timestamp());
