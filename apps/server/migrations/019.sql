-- A recipient can decline a pending invitation; historical revoked rows remain revocation by manager.
alter table acceptances add column declined boolean not null default false;
