create table library_writes(
  actor text not null references people,
  copy text not null references library,
  op text not null,
  expected text not null,
  body jsonb not null,
  result text not null,
  primary key(actor,copy,op),
  foreign key(copy,result) references revisions(copy,id)
);
