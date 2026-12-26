-- Open share links prepare a tentative invitation that only becomes valid
-- after its link has actually been issued. Existing rows stay active.
alter table invitations add column activated_at timestamptz default clock_timestamp();
create index invitations_open_pending on invitations(task,duty)
  where item is null and actor is null and not restricted and activated_at is null;
