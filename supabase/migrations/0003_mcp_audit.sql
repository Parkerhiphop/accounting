begin;

alter table public.mcp_audit_log
  add column changes jsonb not null default '[]',
  add column memory_changes jsonb not null default '[]',
  add column reverted_at timestamptz;

-- Both API paths use the same allowlist without exposing the private table.
create function public.can_use_ledger() returns boolean
language sql stable security invoker set search_path = '' as $$
  select private.is_allowed_user();
$$;

create function public.mcp_edited_ids() returns uuid[]
language sql stable security invoker set search_path = '' as $$
  select coalesce(array_agg(distinct transaction_id), '{}')
  from public.mcp_audit_log cross join lateral unnest(affected_ids) as ids(transaction_id)
  where reverted_at is null;
$$;

create function public.find_description_memory(descriptions text[])
returns table(normalized_description text, category_id uuid)
language sql stable security invoker set search_path = '' as $$
  select m.normalized_description, m.category_id
    from public.description_memory m where m.normalized_description = any(descriptions);
$$;

-- User identity and timestamps always come from default values or the existing row.
create function private.write_mcp_transaction(value public.transactions, inserting boolean)
returns public.transactions
language plpgsql security invoker set search_path = '' as $$
declare
  saved public.transactions;
begin
  if inserting then
    insert into public.transactions (
      id, date, account_id, type, amount, description, category_id, category_source, review_status, review_note,
      to_account_id, to_amount, group_label, group_id, group_receipt_amount, paid_by, offset_note, is_gift,
      budget_override, fixed_cost_id, split_group_id, entry_batch_id, source, import_batch_id
    ) values (
      value.id, value.date, value.account_id, value.type, value.amount, value.description, value.category_id,
      value.category_source, coalesce(value.review_status, 'none'), value.review_note, value.to_account_id,
      value.to_amount, value.group_label, value.group_id, value.group_receipt_amount, value.paid_by,
      value.offset_note, coalesce(value.is_gift, false), value.budget_override, value.fixed_cost_id, value.split_group_id,
      value.entry_batch_id, value.source, value.import_batch_id
    ) returning * into saved;
  else
    update public.transactions set
      date = value.date, account_id = value.account_id, type = value.type, amount = value.amount,
      description = value.description, category_id = value.category_id, category_source = value.category_source,
      review_status = value.review_status, review_note = value.review_note, to_account_id = value.to_account_id,
      to_amount = value.to_amount, group_label = value.group_label, group_id = value.group_id,
      group_receipt_amount = value.group_receipt_amount, paid_by = value.paid_by, offset_note = value.offset_note,
      is_gift = value.is_gift, budget_override = value.budget_override, fixed_cost_id = value.fixed_cost_id,
      split_group_id = value.split_group_id
    where id = value.id returning * into saved;
  end if;
  return saved;
end;
$$;

create function public.apply_mcp_change(tool_name text, tool_args jsonb, operations jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  operation jsonb;
  previous public.transactions;
  replacement public.transactions;
  saved public.transactions;
  entries jsonb := '[]';
  memory_before jsonb := '{}';
  memory_entries jsonb := '[]';
  memory_key text;
  memory_value jsonb;
  keys text[];
  ids uuid[] := '{}';
  audit_id uuid;
begin
  if not public.can_use_ledger() or tool_name not in ('classify_transactions', 'add_transactions', 'update_transaction') then
    raise exception '無法寫入記帳資料';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 1));
  perform id from public.transactions
    where id in (select (op->'after'->>'id')::uuid from jsonb_array_elements(operations) op)
    order by id for update;

  select array_agg(distinct key order by key) into keys from (
    select btrim(op->side->>'description') as key
    from jsonb_array_elements(operations) op cross join (values ('before'), ('after')) as versions(side)
  ) descriptions where key <> '';

  perform normalized_description from public.description_memory
    where normalized_description = any(keys) order by normalized_description for update;
  select coalesce(jsonb_object_agg(normalized_description, to_jsonb(m)), '{}') into memory_before
    from public.description_memory m where normalized_description = any(keys);

  for operation in select item from jsonb_array_elements(operations) item loop
    replacement := jsonb_populate_record(null::public.transactions, operation->'after');
    if operation->'before' = 'null' then
      previous := null;
      replacement.source := 'mcp';
      saved := private.write_mcp_transaction(replacement, true);
    else
      select t.* into previous from public.transactions t where t.id = replacement.id;
      if not found or previous.updated_at is distinct from (operation->'before'->>'updated_at')::timestamptz then
        raise exception '交易已變更，請重新查詢後再試';
      end if;
      if previous.category_source = 'user' and (
        previous.category_id is distinct from replacement.category_id or previous.category_source is distinct from replacement.category_source
      ) then raise exception '這筆交易使用手選類別'; end if;
      saved := private.write_mcp_transaction(replacement, false);
    end if;
    ids := array_append(ids, saved.id);
    entries := entries || jsonb_build_array(jsonb_build_object('before',
      case when operation->'before' = 'null' then null else to_jsonb(previous) - 'user_id' end, 'after', to_jsonb(saved) - 'user_id'));
  end loop;

  foreach memory_key in array coalesce(keys, '{}') loop
    select to_jsonb(m) into memory_value from public.description_memory m where normalized_description = memory_key;
    if memory_before->memory_key is distinct from memory_value then
      memory_entries := memory_entries || jsonb_build_array(jsonb_build_object(
        'key', memory_key, 'before', memory_before->memory_key, 'after', memory_value));
    end if;
  end loop;
  insert into public.mcp_audit_log (tool, args, affected_ids, changes, memory_changes)
    values (tool_name, tool_args, ids, entries, memory_entries) returning id into audit_id;
  return audit_id;
end;
$$;

create function public.revert_mcp_change(audit_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  entry public.mcp_audit_log;
  operation jsonb;
  current_row public.transactions;
  previous public.transactions;
  memory_key text;
  memory_value jsonb;
  memory_previous public.description_memory;
begin
  if not public.can_use_ledger() then raise exception '無法寫入記帳資料'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 1));
  select * into entry from public.mcp_audit_log where id = audit_id for update;
  if not found then raise exception '找不到操作紀錄'; end if;
  if entry.reverted_at is not null then return; end if;
  if jsonb_array_length(entry.changes) = 0 and cardinality(entry.affected_ids) > 0 then
    raise exception '這筆舊紀錄缺少變更前的資料';
  end if;
  perform id from public.transactions where id = any(entry.affected_ids) order by id for update;
  perform normalized_description from public.description_memory where normalized_description in (
    select value->>'key' from jsonb_array_elements(entry.memory_changes)
  ) order by normalized_description for update;

  for operation in select item from jsonb_array_elements(entry.changes) item loop
    select * into current_row from public.transactions where id = (operation->'after'->>'id')::uuid;
    if not found or (to_jsonb(current_row) - 'user_id' - 'updated_at') is distinct from ((operation->'after') - 'updated_at') then
      raise exception '交易已在此操作後變更，無法撤銷';
    end if;
  end loop;
  for operation in select item from jsonb_array_elements(entry.memory_changes) item loop
    select to_jsonb(m) - 'updated_at' into memory_value from public.description_memory m
      where normalized_description = operation->>'key';
    if coalesce(memory_value, 'null') is distinct from (case when operation->'after' = 'null' then 'null'::jsonb else (operation->'after') - 'updated_at' end) then
      raise exception '分類記憶已變更，無法撤銷';
    end if;
  end loop;

  -- Undo the row writes without training description memory a second time.
  perform set_config('accounting.undo_mcp', 'on', true);
  for operation in select item from jsonb_array_elements(entry.changes) item loop
    if operation->'before' = 'null' then
      delete from public.transactions where id = (operation->'after'->>'id')::uuid;
    else
      previous := jsonb_populate_record(null::public.transactions, operation->'before');
      perform private.write_mcp_transaction(previous, false);
    end if;
  end loop;
  perform set_config('accounting.undo_mcp', 'off', true);
  for operation in select item from jsonb_array_elements(entry.memory_changes) item loop
    memory_key := operation->>'key';
    if operation->'before' = 'null' then
      delete from public.description_memory where normalized_description = memory_key;
    else
      memory_previous := jsonb_populate_record(null::public.description_memory, operation->'before');
      insert into public.description_memory (user_id, normalized_description, category_id, hit_count, last_used_at, created_at)
        values (auth.uid(), memory_key, memory_previous.category_id, memory_previous.hit_count,
          memory_previous.last_used_at, memory_previous.created_at)
        on conflict (user_id, normalized_description) do update set category_id = excluded.category_id,
          hit_count = excluded.hit_count, last_used_at = excluded.last_used_at;
    end if;
  end loop;
  update public.mcp_audit_log set reverted_at = clock_timestamp() where id = audit_id;
end;
$$;

create or replace function private.remember_category() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_setting('accounting.undo_mcp', true) = 'on' then return new; end if;
  if new.category_id is not null and new.category_source in ('user', 'ai')
    and btrim(new.description) <> '' then
    insert into public.description_memory (user_id, normalized_description, category_id)
    values (new.user_id, btrim(new.description), new.category_id)
    on conflict (user_id, normalized_description) do update
      set category_id = excluded.category_id, last_used_at = now(),
          hit_count = description_memory.hit_count + 1;
  elsif new.category_id is null and new.category_source = 'user' and old.category_id is not null then
    delete from public.description_memory where user_id = new.user_id
      and normalized_description = btrim(new.description) and category_id = old.category_id;
  end if;
  return new;
end;
$$;

revoke all on function public.can_use_ledger(), public.mcp_edited_ids(), public.find_description_memory(text[]),
  public.apply_mcp_change(text, jsonb, jsonb), public.revert_mcp_change(uuid),
  private.write_mcp_transaction(public.transactions, boolean) from public, anon;
grant execute on function public.can_use_ledger(), public.mcp_edited_ids(), public.find_description_memory(text[]),
  public.apply_mcp_change(text, jsonb, jsonb), public.revert_mcp_change(uuid),
  private.write_mcp_transaction(public.transactions, boolean) to authenticated;

commit;
