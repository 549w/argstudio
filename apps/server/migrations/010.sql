-- Each answer selection has its own identity, including a return to an earlier document.
alter table lessons add column answer_ref uuid not null default gen_random_uuid();
