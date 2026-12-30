-- Retire public open invitation links. Named invitations and WeChat private
-- cards remain valid; accepted memberships and all task data are preserved.
update invitations
 set revoked = true, expires = least(expires, clock_timestamp())
 where actor is null and item is null and not restricted
   and (not revoked or expires > clock_timestamp());
delete from share_codes where invitation is not null;
drop index if exists invitations_open_pending;
alter table share_codes drop column if exists open_invitation;
alter table share_codes drop column if exists invitation;
