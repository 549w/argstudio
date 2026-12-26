-- Cloud personal documents support user-initiated soft deletion; history stays intact.
alter table library add column archived_at timestamptz;
