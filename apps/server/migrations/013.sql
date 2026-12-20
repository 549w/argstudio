-- Private decision reasons are never copied into feedback.
alter table reviews add column feedback text;
