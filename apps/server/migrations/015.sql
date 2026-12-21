-- Existing sessions remain usable. Private acceptance needs a new WeChat login.
alter table sessions add column wechat_key bytea;
create table private_activities(
  invitation text primary key references invitations(id) on delete cascade,
  app text not null,
  activity_id text unique not null,
  expires timestamptz not null
);
