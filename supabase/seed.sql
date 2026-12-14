-- Synthetic demo data for an empty database with one allowed Auth user.
do $$
declare
  owner_id uuid;
begin
  select u.id into strict owner_id
  from auth.users u join private.allowed_users a on a.user_id = u.id and a.email = lower(u.email);

  insert into public.accounts (user_id, id, name, short_name, currency, kind, side, in_quick_entry, legacy_tags, aliases, use_count, sort_order, archived) values
    (owner_id, '00000001-0000-4000-8000-000000000001', 'PayPay Card', 'PayPay Card', 'JPY', 'credit_card', 'liability', true, array['paypay_card']::text[], array['PayPay信用卡', 'PayPay Card', 'PP 卡']::text[], 0, 0, false),
    (owner_id, '00000001-0000-4000-8000-000000000002', 'Suica', 'Suica', 'JPY', 'e_money', 'asset', true, array['suica']::text[], array['西瓜卡']::text[], 0, 1, false),
    (owner_id, '00000001-0000-4000-8000-000000000005', '中信 JCB 卡', '中信 JCB 卡', 'TWD', 'credit_card', 'liability', true, array['中信JCB']::text[], array['中信 JCB', '中信JCB']::text[], 0, 2, false),
    (owner_id, '00000001-0000-4000-8000-000000000004', '現金JPY', '現金JPY', 'JPY', 'cash', 'asset', true, array['cash']::text[], array['日幣現金']::text[], 0, 3, false),
    (owner_id, '00000001-0000-4000-8000-000000000007', 'LINE Bank', 'LINE Bank', 'TWD', 'bank', 'asset', true, array['LineBank']::text[], array['Line Bank', 'LineBank']::text[], 0, 4, false),
    (owner_id, '00000001-0000-4000-8000-000000000009', '現金TWD', '現金TWD', 'TWD', 'cash', 'asset', true, array['cash']::text[], array['台幣現金']::text[], 0, 5, false),
    (owner_id, '00000001-0000-4000-8000-000000000012', '樂天銀行', '樂天', 'JPY', 'bank', 'asset', true, array['rakuten_bank']::text[], array['樂天', 'rakuten_bank', '楽天銀行']::text[], 0, 6, false),
    (owner_id, '00000001-0000-4000-8000-000000000014', '代購A', '代購A', 'JPY', 'proxy', 'liability', true, array['proxy_a']::text[], array[]::text[], 0, 7, false),
    (owner_id, '00000001-0000-4000-8000-000000000018', '國泰證券', '國泰證券', 'TWD', 'brokerage', 'asset', false, array['國泰證券']::text[], array[]::text[], 0, 8, false),
    (owner_id, '00000001-0000-4000-8000-000000000019', 'LINE Bank 貸款', 'LINE Bank 貸款', 'TWD', 'loan', 'liability', false, array['LineBank貸款']::text[], array['Line Bank 貸款', 'LineBank貸款', 'LB 貸款']::text[], 0, 9, false),
    (owner_id, '00000001-0000-4000-8000-000000000024', '國泰銀行 USD', '國泰銀行 USD', 'USD', 'bank', 'asset', false, array['國泰USD']::text[], array['國泰 USD', '國泰USD']::text[], 0, 10, false)
  on conflict (id) do nothing;

  insert into public.categories (user_id, id, name, counts_toward_budget, sort_order) values
    (owner_id, '00000002-0000-4000-8000-000000000001', '旅遊', true, 0),
    (owner_id, '00000002-0000-4000-8000-000000000002', '房租', true, 1),
    (owner_id, '00000002-0000-4000-8000-000000000003', '餐飲', true, 2),
    (owner_id, '00000002-0000-4000-8000-000000000004', '固定開銷', true, 3),
    (owner_id, '00000002-0000-4000-8000-000000000005', '學習／訂閱', true, 4),
    (owner_id, '00000002-0000-4000-8000-000000000006', '娛樂／購物', true, 5),
    (owner_id, '00000002-0000-4000-8000-000000000007', '交通', true, 6),
    (owner_id, '00000002-0000-4000-8000-000000000008', '其他', true, 7),
    (owner_id, '00000002-0000-4000-8000-000000000009', '健康／醫療', true, 8),
    (owner_id, '00000002-0000-4000-8000-000000000010', '社交', true, 9),
    (owner_id, '00000002-0000-4000-8000-000000000011', '通訊', true, 10),
    (owner_id, '00000002-0000-4000-8000-000000000012', '日用品', true, 11),
    (owner_id, '00000002-0000-4000-8000-000000000013', '菸酒', true, 12),
    (owner_id, '00000002-0000-4000-8000-000000000014', '代購收入', true, 13)
  on conflict (id) do nothing;

  insert into public.fixed_costs (user_id, id, name, account_id, currency, amount, other_currency, amount_twd, billing_day, frequency, next_bill_date, share_divisor, counts_toward_budget, valid_from, valid_to, is_loan) values
    (owner_id, '00000003-0000-4000-8000-000000000001', 'LINE Bank 貸款', '00000001-0000-4000-8000-000000000007', 'TWD', '12000', null, null, null, 'monthly', null, 1, true, '2026-11-01', null, true),
    (owner_id, '00000003-0000-4000-8000-000000000002', '房租', '00000001-0000-4000-8000-000000000012', 'JPY', '60000', null, null, null, 'monthly', null, 1, true, '2026-11-01', null, false),
    (owner_id, '00000003-0000-4000-8000-000000000006', '雲端空間', '00000001-0000-4000-8000-000000000024', 'USD', '10', null, null, 12, 'monthly', null, 1, true, '2026-11-01', null, false),
    (owner_id, '00000003-0000-4000-8000-000000000010', '影音訂閱', '00000001-0000-4000-8000-000000000005', 'TWD', '500', null, null, 15, 'monthly', null, 5, true, '2026-11-01', null, false),
    (owner_id, '00000003-0000-4000-8000-000000000019', '健身會費', '00000001-0000-4000-8000-000000000001', 'JPY', '5000', null, null, 12, 'monthly', null, 1, true, '2026-11-01', null, false),
    (owner_id, '00000003-0000-4000-8000-000000000022', '年度會籍', '00000001-0000-4000-8000-000000000001', 'JPY', '4000', null, null, null, 'yearly', '2026-11-30', 1, true, '2026-11-01', null, false)
  on conflict (id) do nothing;

  insert into public.fixed_cost_months (user_id, month, fixed_cost_id, amount, amount_twd, paused, paid) values
    (owner_id, '2026-12-01', '00000003-0000-4000-8000-000000000002', '60000', null, true, false)
  on conflict (user_id, month, fixed_cost_id) do nothing;

  insert into public.month_ends (user_id, month, rate_jpy_twd, rate_usd_twd, rate_date, rate_source_url, loan_interest_twd) values
    (owner_id, '2026-10-01', '0.2', '30', '2026-10-30', null, null),
    (owner_id, '2026-11-01', '0.2', '30', '2026-11-30', null, '2000'),
    (owner_id, '2026-12-01', '0.25', '30', '2026-12-31', null, '2000')
  on conflict (user_id, month) do nothing;

  insert into public.settings (user_id, budget_target_jpy, budget_trial_jpy) values
    (owner_id, '280000', '340000')
  on conflict (user_id) do nothing;

  insert into public.holdings (user_id, account_id, name) values
    (owner_id, '00000001-0000-4000-8000-000000000018', '示例 ETF')
  on conflict (user_id, account_id, name) do nothing;
end;
$$;
