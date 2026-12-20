-- Legacy sessions cannot authorize another device. No WeChat key is copied.
alter table sessions add column channel text not null default 'legacy'
  check(channel in ('legacy','wechat','device'));
create table device_logins (
  id text primary key,
  secret text not null,
  client text not null check(client in ('web','electron')),
  code text not null,
  expires timestamptz not null,
  phone text
);
create index device_login_expiry on device_logins(expires);
