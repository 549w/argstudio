alter table cases add column exported_final text references decisions;
-- Keep previously completed task exports visible to progress queries.
update cases c set exported_final=c.current_final
where c.current_final is not null and exists (
  select 1 from exports e
  cross join lateral jsonb_array_elements(coalesce(e.manifest->'entries','[]'::jsonb)) en
  where e.state='ready' and en->'source' ? 'item' and en->'source'->>'item'=c.id
    and coalesce(en->'source'->>'decision', c.current_final)=c.current_final
);
