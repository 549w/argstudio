-- Short scenes let the computer QR open the mini program share page for an invitation.
create table share_codes(
  scene text primary key,
  task text not null references tasks,
  invitation text not null references invitations,
  actor text not null references people,
  expires timestamptz not null,
  created timestamptz not null default clock_timestamp()
);
