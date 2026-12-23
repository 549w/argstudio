-- A retried createDocument with the same actor and operationId returns the original document.
create table document_creates(
  actor text not null references people,
  id text not null,
  request text not null,
  copy text not null references library(id),
  result jsonb not null,
  primary key(actor,id)
);
