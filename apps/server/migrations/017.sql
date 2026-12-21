-- Existing preferences and historical notices confer no deadline permission.
alter table notices add column due_epoch integer;
create unique index due_per_copy_epoch on notices(copy,due_epoch) where kind='due';
create table deadline_grants (
  copy text primary key references assignments,
  actor text not null references subscriptions,
  epoch integer not null,
  template text not null
);
create index grants_by_actor on deadline_grants(actor);
