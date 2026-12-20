-- Preserve the document and idempotency key of old saves, but remove retired fields from their envelopes.
update operations op set result=jsonb_set(op.result,'{assignment}',
 ((op.result->'assignment')-'space'-'organizationId') ||
 jsonb_build_object('creatorId',t.owner_id,'creator',p.display,'epoch',c.epoch,
 'actions',jsonb_build_object('save',true,'submit',a.duty<>'reviewer' and not c.closed,
 'compare',a.duty='reviewer','decide',a.duty='reviewer' and c.closed)))
 from assignments a join cases c on c.id=a.item join tasks t on t.id=c.task join people p on p.id=t.owner_id
 where op.copy=a.id and op.result ? 'assignment' and not (op.result->'assignment' ? 'actions');
alter table notations add column maintained_by text references people;
alter table uploads add column uploaded_by text references people;
