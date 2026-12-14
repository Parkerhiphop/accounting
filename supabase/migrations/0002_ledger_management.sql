begin;

alter table public.fixed_cost_months add column paid boolean not null default false;

create function public.commit_import(batch jsonb, drafts jsonb, baseline jsonb default null) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  batch_id uuid := (batch->>'id')::uuid;
  draft_dates date[];
begin
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 1));
  if exists (select 1 from public.import_batches where id = batch_id) then return; end if;
  if baseline is not null then
    select array_agg(distinct date) into draft_dates from jsonb_populate_recordset(null::public.transactions, drafts);
    if exists (
      select 1
      from (select id, updated_at from public.transactions where date = any(draft_dates)) stored
      full join jsonb_to_recordset(baseline) as preview(id uuid, updated_at timestamptz) using (id)
      where stored.updated_at is distinct from preview.updated_at
    ) then raise exception '交易已變更，請重新確認配對結果。'; end if;
  end if;
  insert into public.import_batches (id, format, filename, stats, status)
    values (batch_id, batch->>'format', batch->>'filename', batch->'stats', 'committed')
    on conflict (id) do nothing;
  if not found then return; end if;

  insert into public.transactions (
    date, account_id, type, amount, description, to_account_id, to_amount, group_label, group_id,
    paid_by, offset_note, fixed_cost_id, category_source, source, import_batch_id
  )
  select date, account_id, type, amount, description, to_account_id, to_amount, group_label, group_id,
    paid_by, offset_note, fixed_cost_id, 'import', 'import', batch_id
  from jsonb_populate_recordset(null::public.transactions, drafts);
end;
$$;

create function public.revert_import(batch_id uuid) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  update public.import_batches set status = 'reverted' where id = batch_id and status = 'committed';
  if found then delete from public.transactions where import_batch_id = batch_id; end if;
end;
$$;

create function public.version_fixed_cost(previous jsonb, replacement jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  cost public.fixed_costs := jsonb_populate_record(null::public.fixed_costs, replacement);
begin
  perform id from public.fixed_costs where id = (previous->>'id')::uuid for update;
  if exists (select 1 from public.fixed_cost_months where fixed_cost_id = (previous->>'id')::uuid and month >= cost.valid_from)
    or exists (select 1 from public.transactions where fixed_cost_id = (previous->>'id')::uuid and date >= cost.valid_from) then
    raise exception '新版生效月份已有扣款或固定開銷快照';
  end if;
  update public.fixed_costs set valid_to = (previous->>'valid_to')::date
  where id = (previous->>'id')::uuid and valid_to is not distinct from (previous->>'expected_valid_to')::date;
  if not found then raise exception '費率已變更，請重新開啟'; end if;
  insert into public.fixed_costs (id, name, account_id, currency, amount, other_currency, amount_twd, billing_day,
    frequency, next_bill_date, share_divisor, counts_toward_budget, valid_from, valid_to, is_loan)
  values (cost.id, cost.name, cost.account_id, cost.currency, cost.amount, cost.other_currency, cost.amount_twd,
    cost.billing_day, cost.frequency, cost.next_bill_date, cost.share_divisor, cost.counts_toward_budget,
    cost.valid_from, cost.valid_to, cost.is_loan);
end;
$$;

revoke all on function public.commit_import(jsonb, jsonb, jsonb), public.revert_import(uuid),
  public.version_fixed_cost(jsonb, jsonb) from public, anon;
grant execute on function public.commit_import(jsonb, jsonb, jsonb), public.revert_import(uuid),
  public.version_fixed_cost(jsonb, jsonb) to authenticated;

commit;
