begin;

create type public.currency as enum ('JPY', 'TWD', 'USD');
create type public.account_kind as enum ('bank', 'cash', 'e_money', 'credit_card', 'loan', 'proxy', 'brokerage', 'other');
create type public.account_side as enum ('asset', 'liability');
create type public.transaction_type as enum ('expense', 'income', 'transfer', 'paid_by_other', 'refund');
create type public.category_source as enum ('user', 'ai', 'import');
create type public.review_status as enum ('none', 'needs_review');
create type public.transaction_source as enum ('app', 'mcp', 'import');
create type public.billing_frequency as enum ('monthly', 'yearly', 'biennial');
create type public.month_end_status as enum ('draft', 'final');
create type public.reconcile_status as enum ('unresolved', 'accepted', 'fixed');
create type public.import_status as enum ('previewed', 'committed', 'reverted');

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create table private.allowed_users (
  email text primary key check (email = lower(btrim(email)) and email <> ''),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table private.allowed_users enable row level security;
create policy owner_all on private.allowed_users for all to authenticated
  using (user_id = (select auth.uid()) and email = lower((select auth.jwt())->>'email'))
  with check (user_id = (select auth.uid()) and email = lower((select auth.jwt())->>'email'));
revoke all on private.allowed_users from public, anon, authenticated;

create function private.is_allowed_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.allowed_users
    where user_id = auth.uid() and email = lower(auth.jwt()->>'email')
  );
$$;
revoke all on function private.is_allowed_user() from public, anon;
grant execute on function private.is_allowed_user() to authenticated;

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  short_name text not null,
  currency public.currency not null,
  kind public.account_kind not null,
  side public.account_side not null,
  in_quick_entry boolean not null default true,
  legacy_tags text[] not null default '{}',
  aliases text[] not null default '{}',
  use_count integer not null default 0 check (use_count >= 0),
  sort_order integer not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, name)
);

create function private.default_account_side() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.side is null then
    new.side := case when new.kind in ('credit_card', 'loan', 'proxy')
      then 'liability'::public.account_side else 'asset'::public.account_side end;
  end if;
  return new;
end;
$$;
create trigger default_account_side before insert on public.accounts
  for each row execute function private.default_account_side();

create table public.holdings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_id uuid not null,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, account_id, name),
  foreign key (user_id, account_id) references public.accounts(user_id, id)
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  counts_toward_budget boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  unique (user_id, name)
);

create table public.fixed_costs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  account_id uuid,
  currency public.currency not null,
  amount numeric(14,2) not null check (amount >= 0),
  other_currency text,
  amount_twd numeric(14,2) check (amount_twd >= 0),
  billing_day smallint check (billing_day between 1 and 31),
  frequency public.billing_frequency not null default 'monthly',
  next_bill_date date,
  share_divisor integer not null default 1 check (share_divisor > 0),
  counts_toward_budget boolean not null default true,
  valid_from date not null check (extract(day from valid_from) = 1),
  valid_to date check (valid_to >= valid_from),
  is_loan boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  foreign key (user_id, account_id) references public.accounts(user_id, id)
);

create table public.fixed_cost_months (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  fixed_cost_id uuid not null,
  amount numeric(14,2) not null check (amount >= 0),
  amount_twd numeric(14,2) check (amount_twd >= 0),
  paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, month, fixed_cost_id),
  foreign key (user_id, fixed_cost_id) references public.fixed_costs(user_id, id)
);

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  format text not null,
  filename text,
  status public.import_status not null default 'previewed',
  stats jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  account_id uuid not null,
  type public.transaction_type not null,
  amount numeric(14,2),
  description text not null,
  category_id uuid,
  category_source public.category_source,
  review_status public.review_status not null default 'none',
  review_note text,
  to_account_id uuid,
  to_amount numeric(14,2) check (to_amount > 0),
  group_label text,
  group_id uuid,
  group_receipt_amount numeric(14,2) check (group_receipt_amount > 0),
  paid_by text,
  offset_note text,
  is_gift boolean not null default false,
  budget_override boolean,
  fixed_cost_id uuid,
  split_group_id uuid,
  entry_batch_id uuid,
  source public.transaction_source not null default 'app',
  import_batch_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (type = 'paid_by_other' and amount is null)
    or (type <> 'paid_by_other' and amount is not null and amount > 0)
  ),
  check (
    (type = 'transfer' and to_account_id is not null and account_id <> to_account_id)
    or (type <> 'transfer' and to_account_id is null and to_amount is null)
  ),
  foreign key (user_id, account_id) references public.accounts(user_id, id),
  foreign key (user_id, to_account_id) references public.accounts(user_id, id),
  foreign key (user_id, category_id) references public.categories(user_id, id),
  foreign key (user_id, fixed_cost_id) references public.fixed_costs(user_id, id),
  foreign key (user_id, import_batch_id) references public.import_batches(user_id, id)
);
create index transactions_user_date_idx on public.transactions(user_id, date desc, created_at desc, id);
create index transactions_user_entry_batch_idx on public.transactions(user_id, entry_batch_id) where entry_batch_id is not null;

create table public.month_ends (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  rate_jpy_twd numeric(12,6) check (rate_jpy_twd > 0),
  rate_usd_twd numeric(12,6) check (rate_usd_twd > 0),
  rate_source_url text,
  rate_date date,
  loan_interest_twd numeric(14,2) check (loan_interest_twd >= 0),
  balances_raw_text text,
  report jsonb not null default '{}',
  status public.month_end_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, month)
);

create table public.balance_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month date not null,
  account_id uuid,
  holding_id uuid,
  balance numeric(14,2) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(account_id, holding_id) = 1),
  unique (user_id, month, account_id),
  unique (user_id, month, holding_id),
  foreign key (user_id, month) references public.month_ends(user_id, month) on delete cascade,
  foreign key (user_id, account_id) references public.accounts(user_id, id),
  foreign key (user_id, holding_id) references public.holdings(user_id, id)
);

create table public.reconcile_notes (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  month date not null,
  account_id uuid not null,
  diff_amount numeric(14,2) not null,
  status public.reconcile_status not null default 'unresolved',
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, month, account_id),
  foreign key (user_id, month) references public.month_ends(user_id, month) on delete cascade,
  foreign key (user_id, account_id) references public.accounts(user_id, id)
);

create table public.description_memory (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  normalized_description text not null,
  category_id uuid not null,
  hit_count integer not null default 1 check (hit_count > 0),
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, normalized_description),
  foreign key (user_id, category_id) references public.categories(user_id, id) on delete cascade
);

create table public.mcp_audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tool text not null,
  args jsonb not null default '{}',
  affected_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  budget_target_jpy numeric(14,2) not null default 280000 check (budget_target_jpy > 0),
  budget_trial_jpy numeric(14,2) not null default 340000 check (budget_trial_jpy > 0),
  recurring_income_scenarios jsonb not null default '[]',
  import_mappings jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create trigger touch_updated_at before update on private.allowed_users
  for each row execute function private.touch_updated_at();

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'accounts', 'holdings', 'categories', 'transactions', 'fixed_costs',
    'fixed_cost_months', 'month_ends', 'balance_snapshots', 'reconcile_notes',
    'description_memory', 'import_batches', 'mcp_audit_log', 'settings'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format(
      'create policy owner_all on public.%I for all to authenticated
       using (user_id = (select auth.uid()) and (select private.is_allowed_user()))
       with check (user_id = (select auth.uid()) and (select private.is_allowed_user()))',
      table_name
    );
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on public.%I to authenticated', table_name);
    execute format(
      'create trigger touch_updated_at before update on public.%I
       for each row execute function private.touch_updated_at()', table_name
    );
  end loop;
end;
$$;

create function private.apply_entry_memory() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.entry_batch_id is not null and new.source = 'app' and new.split_group_id is null then
    if new.category_id is null and btrim(new.description) <> '' then
      update public.description_memory
      set hit_count = hit_count + 1, last_used_at = now()
      where user_id = new.user_id and normalized_description = btrim(new.description)
      returning category_id into new.category_id;
      if new.category_id is not null then new.category_source := 'user'; end if;
    end if;
  end if;
  return new;
end;
$$;
create trigger apply_entry_memory before insert on public.transactions
  for each row execute function private.apply_entry_memory();

create function private.remember_category() returns trigger
language plpgsql set search_path = '' as $$
begin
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
create trigger remember_category after update on public.transactions
  for each row when (
    old.category_id is distinct from new.category_id or
    old.category_source is distinct from new.category_source or
    old.description is distinct from new.description
  ) execute function private.remember_category();

create function private.count_entry_accounts() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Lock in a consistent order when batches touch multiple accounts.
  perform a.id from public.accounts a
  join (select distinct user_id, account_id from batch_rows where entry_batch_id is not null and split_group_id is null) b
    on (a.user_id, a.id) = (b.user_id, b.account_id)
  order by a.id for update of a;

  update public.accounts a set use_count = a.use_count + b.uses
  from (
    select user_id, account_id, count(*)::integer as uses from batch_rows
    where entry_batch_id is not null and split_group_id is null group by user_id, account_id
  ) b where (a.user_id, a.id) = (b.user_id, b.account_id);
  return null;
end;
$$;
create trigger count_entry_accounts after insert on public.transactions
  referencing new table as batch_rows for each statement execute function private.count_entry_accounts();

-- Save both sides of a split in one transaction and reject a stale edit.
create function public.split_transaction(
  transaction_id uuid, expected_updated_at timestamptz, changes jsonb,
  recovered numeric, receiving_account uuid, receiving_amount numeric
) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  current_row public.transactions;
  edited public.transactions;
  split_id uuid := gen_random_uuid();
  cross_currency boolean;
begin
  select * into current_row from public.transactions t
    where t.id = transaction_id for update;
  if not found or current_row.updated_at <> expected_updated_at then
    raise exception '這筆交易已變更，請重新開啟';
  end if;
  edited := jsonb_populate_record(current_row, changes);
  if current_row.split_group_id is not null or edited.type <> 'expense'
    or edited.fixed_cost_id is not null or edited.amount is null
    or recovered is null or recovered <= 0 or recovered >= edited.amount
    or receiving_account is null or receiving_account = edited.account_id then
    raise exception '收回金額必須小於原金額，並選擇不同的收款帳戶';
  end if;
  select a.currency <> b.currency into cross_currency from public.accounts a
    cross join public.accounts b where a.id = edited.account_id and b.id = receiving_account;
  if not found or (cross_currency and (receiving_amount is null or receiving_amount <= 0)) then
    raise exception '請確認收款帳戶與入帳金額';
  end if;
  update public.transactions set
    date = edited.date, account_id = edited.account_id, type = 'expense',
    amount = edited.amount - recovered, description = edited.description,
    category_id = edited.category_id, category_source = edited.category_source,
    review_status = edited.review_status, review_note = edited.review_note,
    to_account_id = null, to_amount = null,
    group_label = edited.group_label, group_id = edited.group_id, group_receipt_amount = edited.group_receipt_amount,
    paid_by = null, offset_note = edited.offset_note, is_gift = edited.is_gift,
    budget_override = edited.budget_override, fixed_cost_id = null, split_group_id = split_id
    where id = transaction_id;

  insert into public.transactions (
    date, account_id, type, amount, description, to_account_id, to_amount,
    split_group_id, entry_batch_id, source, import_batch_id
  ) values (
    edited.date, edited.account_id, 'transfer', recovered, '代墊收回・' || edited.description,
    receiving_account, case when cross_currency then receiving_amount end,
    split_id, current_row.entry_batch_id, current_row.source, current_row.import_batch_id
  );
end;
$$;
revoke all on function public.split_transaction(uuid, timestamptz, jsonb, numeric, uuid, numeric) from public, anon;
grant execute on function public.split_transaction(uuid, timestamptz, jsonb, numeric, uuid, numeric) to authenticated;

commit;
