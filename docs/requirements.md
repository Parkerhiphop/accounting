# 個人記帳 Web App：需求規格 v3

> 本文件記錄需求與設計決策。帳戶明細、金額及匯率均為示例。
> 線稿：[wireframes.html](./wireframes.html)
> 示範資料見 [synthetic fixtures](../test/fixtures/synthetic/)。

**分工**：使用者 平常只記「項目、帳戶、金額」，分類、總評和分析都交給 AI。
- **人**：在 App 裡選帳戶、輸入項目和金額；月底貼上帳戶餘額
- **App**：存資料、算數字、比對記帳和實際餘額。**App 本身不呼叫任何 AI API**
- **AI**：使用者 在 Claude chat 裡透過 **MCP** 操作 App 的資料，包括分類、辨識特殊情況（代墊、別人付等）、產生月報、口述記帳。用的是 使用者的 Claude 訂閱，不需要 API key，也沒有 API 費用

---

## 0. 決策紀錄

已無待確認題目。

**已定案**：
- **預算範圍（Q1）**：預算包含**所有**支出：各幣別的消費（含旅遊）、所有固定開銷（JPY／TWD／USD），以及 LINE Bank 貸款的**整筆月繳**（本金＋利息）。台幣和美金換算成日幣後計入。類別和交易的「計入預算」開關仍然保留，但預設全部計入
- **預算金額**：目標 ¥280,000／試算 ¥340,000。可在設定頁修改
- **匯率（Q2）**：每個月底做報表時更新一次（臺銀即期中價）。當月的換算一律用**上個月底**的匯率，不另外提供手動覆寫
- AI 只透過 MCP（方案 A），App 不接 Anthropic API
- 記帳只有一種介面（W1），不分模式
- 不做精確格式的 Obsidian 匯出；只做「匯入舊流水帳」和「匯出給 AI」
- 技術棧：Vite + React SPA + Hono Worker

---

## 1. 目標與範圍

這是供單一使用者使用的記帳網頁，用來取代「口述 → 手動貼進 Obsidian → 月底丟給 AI」的流程。

**首要目標**：控制每月預算，而不只是記錄。
**次要目標**：
- 月底貼上各帳戶的實際餘額，比對記帳和實際金流的差異
- 在 Claude chat 裡分類、做月度分析
- 看長期趨勢

**不做**：
- 串接銀行、信用卡或券商 API
- 讀 email
- 截圖 OCR
- 存卡號或密碼
- 多使用者
- App 內建 AI
- 精確格式的 Obsidian 匯出

**使用情境**：平常在手機瀏覽器記帳（多半在外面），月底結算和匯入在桌機做。介面用繁體中文；日期和「今天」一律以 `Asia/Tokyo` 計算。

---

## 2. 技術架構

| 項目 | 決定 |
|---|---|
| 前端 | Vite + React + TypeScript、React Router、TanStack Query；圖表用 Recharts |
| API | Hono on Cloudflare Workers，同一個 Worker 用 Static Assets 提供 SPA |
| MCP | 同一個 Worker 提供遠端 MCP server（`/mcp`），使用 Cloudflare `agents` 套件的 `McpAgent` 和 `@cloudflare/workers-oauth-provider` |
| DB／Auth | Supabase（Postgres + Auth）；schema 用 `supabase/migrations/*.sql` 管理 |
| 金額運算 | 前後端都用 `decimal.js`，金額的加減乘除不准用 JS number |
| 測試 | Vitest；計算邏輯全部寫成純函式，放在 `src/domain/`，不依賴 DB |

**為什麼不用 Next.js**：
- 只有一個使用者，不需要 SEO 或 SSR
- 一般 CRUD 由前端直連 Supabase（anon key + RLS）就夠了
- MCP server 本來就要放在 Worker 上，SPA + Hono 用同一個 Worker 最簡單

**Worker 負責的事**（其他都由前端直連 Supabase）：
1. `/mcp`：MCP server（§5.6）
2. `/oauth/*`：MCP 的 OAuth 流程。claude.ai 自訂 connector 要求 OAuth，授權頁沿用 Supabase magic link 登入，只允許白名單的 email
3. P2：Cron Trigger，每月抓臺銀匯率

**`src/domain/` 前後端共用**：MCP 工具回傳的數字和網頁顯示的數字，必須出自同一組純函式。

**Secrets**：
- `SUPABASE_URL`、`SUPABASE_ANON_KEY` 放在 Cloudflare `vars`（anon key 本來就是公開的）
- `SUPABASE_SERVICE_ROLE_KEY`、`OAUTH_COOKIE_SECRET` 用 Worker secret
- OAuth token 存在 Workers KV
- 以上都不能出現在前端 bundle，也不能進 repo

**Auth**：Supabase Auth email magic link。Supabase 專案關閉公開註冊，只手動建立 一個白名單帳號，RLS 再加一層檢查（§3.10）。MCP 寫入 DB 時，用 OAuth 綁定的那個使用者身分操作，不用 service role 繞過 RLS。

---

## 3. 資料模型

所有表都有 `user_id uuid not null default auth.uid()`、`created_at`、`updated_at`。金額欄位用 `numeric(14,2)`，匯率用 `numeric(12,6)`。

### 3.1 幣別
enum `currency`：`JPY` | `TWD` | `USD`。EUR 只出現在固定開銷的年費，先用 `other_currency` 文字欄位，加上手填的 TWD 換算值處理。

### 3.2 accounts（帳戶）

| 欄位 | 說明 |
|---|---|
| `name` | 顯示名稱，也就是畫面上的 label。例：「PayPay Card」「現金 JPY」「現金 TWD」 |
| `short_name` | 下拉選單顯示的名稱，和 `name` 相同。命名規則：信用卡寫「XX 卡」，銀行寫「XX銀行」（例外：PayPay Card） |
| `currency` | 固定幣別 |
| `kind` | `bank` / `cash` / `e_money` / `credit_card` / `loan` / `proxy`（代購代收代付）/ `brokerage` / `other` |
| `side` | `asset` / `liability`。預設由 kind 決定：credit_card、loan、proxy 是 liability |
| `in_quick_entry` | 要不要出現在記帳畫面的帳戶選單。郵局、富邦、證券這類只在月底快照出現的帳戶設為 false |
| `legacy_tags` | text[]，舊 Obsidian tag，匯入時用。例：`{paypay_card}`；現金 TWD 是 `{cash}`，加上「NTD 前綴」規則 |
| `aliases` | text[]，名稱別名。月底貼上餘額、MCP 用名稱找帳戶時拿來比對。例：`{樂天, rakuten_bank, 楽天銀行}` |
| `use_count`、`sort_order`、`archived` | 選單排序，常用的排前面 |

**種子資料**（`supabase/seed.sql` 中的示例帳戶）：

| 幣別 | 記帳用（in_quick_entry） | 只出現在月底快照 |
|---|---|---|
| TWD | 中信 JCB 卡、LINE Bank、現金TWD | 國泰證券（券商）、LINE Bank 貸款 |
| JPY | PayPay Card、現金JPY、Suica、樂天銀行、代購A（代收代付） | — |
| USD | — | 國泰銀行 USD |

### 3.3 holdings（投資持股，月底快照用）
欄位：`account_id(brokerage), name`。例：示例 ETF。

### 3.4 categories（類別）
欄位：`name, counts_toward_budget bool, sort_order`。
種子（全部預設計入預算）：旅遊、房租、餐飲、固定開銷、學習／訂閱、娛樂／購物、交通、其他、健康／醫療、社交、通訊、日用品、菸酒、代購收入（只用在收入）。

### 3.5 transactions（交易）

| 欄位 | 說明 |
|---|---|
| `date` | date（Tokyo） |
| `account_id` | 付款或出帳的帳戶 |
| `type` | 見下表 |
| `amount` | numeric，正數；`paid_by_other` 為 null |
| `description` | 使用者輸入的文字，原樣保存 |
| `category_id` | **可為 null**，由 AI 透過 MCP 填入，或由使用者手動選 |
| `category_source` | `user` / `ai` / `import`。使用者手動改過的是 `user`，之後 AI 不能覆蓋 |
| `review_status` | `none` / `needs_review`。AI 透過 MCP 標記需要使用者確認的交易 |
| `review_note` | AI 留下的建議。例：「看起來是代墊，要拆帳嗎？」 |
| `to_account_id`、`to_amount` | 轉帳用；跨幣別時，`to_amount` 是目標帳戶收到的金額 |
| `group_label` | 子項分組。例：「超市」。超市總額拆成品項時使用 |
| `paid_by` | 別人付：付款人 |
| `offset_note` | 互抵說明。例：「抵 11/06 赤から」 |
| `is_gift` | 送禮 |
| `budget_override` | null 表示依類別決定；true/false 表示強制計入／不計入預算 |
| `fixed_cost_id` | 這筆是某個固定開銷的實際扣款（§3.6 防重複） |
| `split_group_id` | 代墊拆帳：從同一筆總額拆出來的幾筆共用同一個 id |
| `entry_batch_id` | 同一次「送出」的幾筆共用，方便整批撤銷 |
| `source` | `app` / `mcp` / `import` |
| `import_batch_id` | 匯入批次 |

**type**：

| type | 意義 | 算消費？ | 算收入？ |
|---|---|---|---|
| `expense` | 消費 | ✅ | |
| `income` | 收入 | | ✅ |
| `transfer` | 自己的帳戶之間移動錢，包括轉帳、儲值、提領、換匯、繳卡費、代墊收回、代購代收代付 | | |
| `paid_by_other` | 別人付，沒有金額 | | |
| `refund` | 退款，抵減消費 | 負向 | |

### 3.6 fixed_costs（固定開銷）

| 欄位 | 說明 |
|---|---|
| `name`、`account_id`、`currency`、`amount` | 例：健身會費、PayPay Card、JPY、5000 |
| `billing_day` | 每月幾號扣款，可為 null |
| `frequency` | `monthly` / `yearly` / `biennial` |
| `next_bill_date` | 年繳、兩年繳用 |
| `share_divisor` | 分攤人數。例：Netflix 460 ÷ 5，存 5 |
| `counts_toward_budget` | 預設 true（不分幣別） |
| `valid_from`、`valid_to` | 這個費率生效的月份。改價時結束舊的一列、新增一列，舊月份不受影響 |
| `is_loan` | 用於 LINE Bank 貸款這類項目：`amount` 是整筆月繳，利息每月另外輸入（§3.7）。**預算算整筆月繳**；月底財報的「記帳開銷」只算利息（本金償還是負債減少，不是消費），兩者口徑不同，畫面上要標明 |

**fixed_cost_months**：某個月實際套用的固定開銷快照，欄位是月份、fixed_cost_id、金額、TWD 換算。第一次打開某個月時，從 `fixed_costs` 產生。可以手動修改當月金額，或標記「本月暫停」。

**防重複**：當交易的 `fixed_cost_id` 指向某個固定開銷時（例：11/17 Anytime Fitness 改從中信JCB 扣款、11/27 ahamo 手動繳費）：
- 這筆**不**算進當日總額，也不算進記帳開銷
- 固定開銷改用這筆的實際金額，只算一次

### 3.7 month_ends（月底結算）

- `month_ends`：
  - `month`（該月 1 號）
  - `rate_jpy_twd`、`rate_usd_twd`、`rate_source_url`、`rate_date`
  - `loan_interest_twd`
  - `balances_raw_text`：使用者貼上的原文
  - `report jsonb`：月報各段落，透過 MCP 寫入，也可以在網頁上編輯
  - `status`：draft／final
- `balance_snapshots`：`month`、`account_id` 或 `holding_id`、`balance`（負債存正數）
- `reconcile_notes`：`month`、`account_id`、`diff_amount`、`status`（`unresolved` / `accepted` / `fixed`）、`note`。也就是財報裡的「未對上差額（可接受）」

### 3.8 description_memory（記住常用對應）

欄位：`normalized_description`、`category_id`、`hit_count`、`last_used_at`。

- 使用者手動選類別、或 AI 透過 MCP 寫入類別時，upsert 一筆
- 用途一：記帳時，說明完全相同就直接帶入類別（`category_source = user`，因為等於沿用使用者以前的選擇），不用等 AI
- 用途二：MCP 工具 `list_unclassified` 會一併回傳相關的對應，讓 AI 分類時有範例可以參考

### 3.9 import_batches、mcp_audit_log、settings

- `import_batches`：`format, filename, status(previewed/committed/reverted), stats jsonb`
- `mcp_audit_log`：記錄每次 MCP **寫入**操作，欄位是 `tool`、`args jsonb`、`affected_ids`、`created_at`。交易列表可以篩選「由 AI 修改」，並能撤銷某次操作
- `settings`（單列）：
  - `budget_target_jpy = 280000`、`budget_trial_jpy = 340000`
  - `recurring_income_scenarios jsonb`（例：兼職收入 NT$10,000／月）
  - `import_mappings jsonb`

### 3.10 RLS

每張表：
```sql
alter table <t> enable row level security;
create policy "owner_all" on <t>
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
```

第二道防線：在 `private.allowed_users(email)` 放使用者的 email，policy 加上 `and exists (select 1 from private.allowed_users a where a.email = auth.jwt()->>'email')`。email 不寫進 migration，部署時手動 insert。

---

## 4. 頁面清單

| 路徑 | 頁面 | 階段 | 線稿 |
|---|---|---|---|
| `/` | 記帳：選帳戶與去向、輸入多筆、今天和最近的紀錄、預算警告 | MVP | W1 |
| `/` → 點某筆 | 編輯單筆（bottom sheet） | MVP | W2 |
| `/dashboard` | 本月儀表板 | MVP | W3 |
| `/dashboard/trace?metric=…` | 數字追溯：列出算進去的每一筆交易 | MVP | W4 |
| `/transactions` | 交易列表：依月份、日期分組，可篩選、可批次修改 | MVP | W5 |
| `/import` | 匯入舊 Obsidian 流水帳（P2 加入 CSV） | MVP | W6 |
| `/month-end/:yyyy-mm` | 月底：貼上餘額 → 對帳 → 月報 | P2 | W7 |
| `/trends` | 財務趨勢 | P2 | W8 |
| `/fixed-costs` | 固定開銷管理 | MVP | — |
| `/settings` | 帳戶、類別、預算、匯入欄位對應、MCP 連線說明 | MVP | — |
| `/login` | Magic link 登入 | MVP | — |

手機版底部 tab bar 有四格：「記帳／儀表板／交易／更多」。有「待確認」或「未分類」的交易時，「交易」tab 會顯示數字徽章。

---

## 5. 功能需求

### 5.1 記帳輸入（MVP）（W1）

**只有一種介面，不分消費、收入、轉帳模式。** 畫面由上而下：

1. **日期**：右上角的 chip，預設今天，點了可以改
2. **帳戶**：下拉選單（原生 `<select>`），依幣別分組（JPY／TWD／USD），組內按使用次數排序，預設選上次用的帳戶
3. **去向**：下拉選單，第一個固定是「消費」（預設），第二個是「收入」，後面是「轉到帳戶」分組（依幣別，不含目前選的帳戶）
   - 選「消費」：每一行存成 `expense`
   - 選「收入」：每一行存成 `income`，錢進到上面選的帳戶
   - 選某個帳戶：每一行存成 `transfer`，從帳戶轉到去向帳戶
4. **輸入框**（多行 textarea）：每一行一筆，寫成 `說明 金額` 或 `金額 說明`
   - 去向是幣別不同的帳戶時（換匯），每一行寫兩個金額：第一個是轉出帳戶的幣別，第二個是轉入帳戶的幣別。輸入框上方會顯示提示「幣別不同：每行寫兩個金額」
5. **送出**按鈕：按鈕上顯示會存幾筆，例如「送出 3 筆」

**輸入框的解析規則**（純函式 `parseEntryLines(text, ctx) → Draft[] + LineError[]`）：
- 金額：每行第一個數字，可以有逗號（`1,200`）。換匯時取前兩個數字
- 其餘文字當作說明，原樣保存
- 沒有金額、但含「付」的行，例如 `甜點 朋友A付`，存成 `paid_by_other`
- 其他沒有金額的行標為錯誤，不送出
- 不支援其他行內語法，維持簡單

**送出之後**：
1. 不跳出確認畫面，所有解析成功的行立刻存檔，顯示在下方的「今天」列表
2. 類別：說明在 `description_memory` 裡有完全相同的紀錄，就直接帶入；沒有的話顯示「未分類」，等之後在 chat 裡請 AI 分類，或自己點進去選
3. 輸入框上方顯示一行：`已記 2 筆，¥1,500｜本月 ¥115,000`，點「復原」可以整批刪除
4. 如果預算進度超前，接著顯示 §5.4 的警告
5. 解析失敗的行留在輸入框裡，旁邊用紅字標原因

**送出後，帳戶和去向都保持原本的選擇**（不會自動跳回「消費」）。但去向不是「消費」時，去向選單用醒目色標示，避免下一次記帳時忘記切回來。

### 5.2 編輯單筆（MVP）（W2）

點列表上的任何一筆，會從下方滑出編輯畫面。**只有點既有的交易才會出現，送出時不會出現。**

欄位：日期、帳戶、去向（消費／收入／帳戶）、金額（換匯時有兩個）、說明、類別（chip 選單；由 AI 填的旁邊標「AI」）、計入預算（依類別／計入／不計入）。

進階操作（按鈕）：
- **拆帳（代墊）**：輸入收回的金額和收款帳戶，系統把這筆拆成「收回份（transfer）」和「自己份（expense）」，兩筆共用 `split_group_id`。例：3000 拆成「2000 轉入現金JPY」和「1000 晚餐」
- **別人付**：改成 `paid_by_other`，填付款人，可以選「抵哪一筆」
- **送禮**：設定 `is_gift`
- **分組**：輸入店名和小票總額，把同一天、同帳戶的幾筆歸成一組，並顯示「品項加總 vs 小票總額」的差額
- **連到固定開銷**：設定 `fixed_cost_id`
- **刪除**

`needs_review` 的交易，編輯畫面頂端會顯示 AI 的 `review_note`，下方有「已處理」按鈕可以清除標記。

### 5.3 特殊情況怎麼記

| 情境 | 怎麼輸入（W1） | 存成什麼 |
|---|---|---|
| 轉帳、儲值、提領、繳卡費 | 帳戶選轉出帳戶，去向選轉入帳戶，輸入 `儲值 2000` | `transfer` |
| 換匯 | 帳戶選 LINE Bank，去向選現金JPY，輸入 `換匯 2400 12000` | `transfer`，`amount` + `to_amount` |
| 收入 | 帳戶選收款帳戶，去向選收入，輸入 `二手書 500` | `income` |
| 代墊 | 先照常記總額 `晚餐 3000`，再到編輯畫面按「拆帳」，或在 chat 裡請 AI 處理 | 兩筆，共用 `split_group_id` |
| 別人付 | `甜點 朋友A付` | `paid_by_other` |
| 送禮 | `送朋友A的筆記本 1800`，再到編輯畫面按「送禮」，或由 AI 判斷 | `expense` + `is_gift` |
| 代購A | 對方儲值：帳戶選代購A，去向選樂天銀行，輸入 `儲值 20000`。幫對方買：帳戶選 PayPay Card，去向選代購A。賺頭：去向選收入 | 代購A是 liability 帳戶。不記品項 |
| LINE Bank 貸款 | 設成固定開銷，`is_loan` | 消費只算當月利息（月底輸入）；Runway 算整筆月繳 12,000 |

### 5.4 預算進度警告（MVP）

純函式 `budgetStatus(month, today, spentJpy, budgetJpy) → Warning | null`：

```
進度預算 = 本月固定開銷 + (月預算 − 本月固定開銷) × (今天是第幾天 ÷ 當月天數)
已花     = 本月計入預算的交易（換算成 JPY）+ 本月計入預算的固定開銷
每日可花 = (月預算 − 已花) ÷ (當月天數 − 今天 + 1)
```

- 範圍：所有消費（含旅遊）＋所有固定開銷＋貸款整筆月繳。TWD、USD 用**上個月底**的匯率換算成 JPY；本月月底匯率還沒輸入前，一律用上個月的
- 上個月底的匯率也還沒有時（例如第一次使用），台幣和美金支出不換算，警告列加註「缺：上月底匯率，台幣／美金支出未計入」
- 固定開銷（含貸款）在已花和預算兩邊都算整月的金額，也就是月初就全額計入已花
- 兩個預算（目標、試算）各算一次。以下超前示例以 12 月 7 日、固定開銷 ¥63,000、已花 ¥115,000 計算
- 已花 > 進度預算：`⚠️ 比 ¥28 萬預算進度超前 ¥3,000（+3%），這個月剩下每天只能花 ¥6,600。`（百分比 = 超前金額 ÷ 進度預算）
- 已花 > 整月預算：`⛔ 已超過 ¥28 萬月預算 ¥8,200。`
- 沒有超前就**什麼都不顯示**，不加稱讚或任何其他文字
- 兩個預算都超前時顯示兩行，¥28 萬那行放上面
- 未分類的交易照樣計入預算（預算本來就包含所有類別，分類與否不影響預算進度）

### 5.5 交易列表（MVP）（W5）

- 依日期分組。日期標題顯示當日消費總額，JPY 和 TWD 分開，例如 `12/06（日）¥19,200`。總額**不含** transfer、income、paid_by_other，以及有 `fixed_cost_id` 的交易
- 每一列：說明｜金額（含幣別符號 ¥／NT$／$）｜帳戶 label｜類別 label
- 轉帳列寫成 `PayPay Card → Suica　¥2,000　儲值`，用灰色顯示
- 別人付寫成 `甜點　朋友A付`，沒有金額
- 分組：店名一列，品項縮排在下面
- 篩選：帳戶、類別、類型、待確認、未分類、AI 修改過
- 多選後可以批次修改類別或帳戶
- 「匯出給 AI」按鈕（§5.7）

### 5.6 MCP server（MVP）

讓使用者在 Claude chat（claude.ai 或 Claude Code）加入一個自訂 connector，直接讀寫記帳資料。

**連線**：
- 遠端 MCP，網址是 `https://<worker>/mcp`，使用 Streamable HTTP transport，搭配 OAuth
- 設定頁寫明怎麼在 claude.ai 加入 connector

**工具清單**（MVP 先做前 7 個）：

| 工具 | 類型 | 說明 |
|---|---|---|
| `get_reference` | 讀 | 帳戶清單（名稱、幣別、kind、aliases）、類別清單、記帳規則摘要（§5.3 的表）、固定開銷清單 |
| `list_transactions` | 讀 | 參數有 `from`、`to`、`account?`、`category?`、`only_unclassified?`、`only_needs_review?`。回傳交易和 `description_memory` 裡的相關對應 |
| `classify_transactions` | 寫 | `[{id, category, review_note?}]`。不會覆蓋 `category_source = user` 的交易；有 `review_note` 時，把那筆設成 `needs_review` |
| `add_transactions` | 寫 | `[{date, account, to?, amount, to_amount?, description, type?}]`，讓使用者在 chat 裡口述記帳。帳戶用名稱或別名指定；對不到帳戶或幣別不明時，**整批拒絕並回傳錯誤**，不猜 |
| `update_transaction` | 寫 | 修改單筆，包括拆帳（`split`）、別人付、送禮、連到固定開銷 |
| `get_month_summary` | 讀 | 回傳 §5.7 的整份資料（JSON 版） |
| `get_budget_status` | 讀 | 兩個預算的進度、每日可花、警告文字 |
| `set_month_end_balances` | 寫（P2） | `[{account_or_holding, balance}]` 加上匯率；對不到的名稱回傳錯誤 |
| `get_reconciliation` | 讀（P2） | §5.10 的逐帳戶對帳表、倒推開銷、吻合度 |
| `save_month_report` | 寫（P2） | 寫入月報各段落：`headline`、`review`、`large_items`、`notable_dates`、`unreconciled_notes` |

**規則**：
- 所有寫入工具都要寫一筆 `mcp_audit_log`，網頁上可以撤銷
- 工具回傳的數字一律由 `src/domain/` 的純函式計算，和網頁顯示的一致
- 每個工具的 description 都要寫清楚記帳規則，讓 AI 不需要事先知道使用者的習慣。例如 `add_transactions` 要說明「代墊先記總額再用 update_transaction 拆」「轉帳不算消費」
- 寫入工具回傳變更摘要，例如「已分類 12 筆；2 筆標成待確認」

**典型用法**（寫進 README，也放在設定頁）：
- 半夜在 chat 說「把這週未分類的分一分」：AI 依序呼叫 `get_reference`、`list_transactions(only_unclassified)`、`classify_transactions`
- 「11/07 午餐 1200 PayPay Card，抵 11/06 朋友A付的晚餐」：AI 呼叫 `add_transactions`，再用 `update_transaction` 寫入互抵資訊
- 月底：在 chat 裡貼上各帳戶餘額，AI 呼叫 `set_month_end_balances`、`get_reconciliation`，跟使用者討論差額，最後用 `save_month_report` 寫入月報

### 5.7 匯出給 AI（MVP）

交易列表、月底頁和趨勢頁都有「匯出給 AI」按鈕。選好範圍（整月或日期區間）後產生一份 Markdown，按一下就能複製，可以貼到任何 AI。MCP 的 `get_month_summary` 回傳的是同一份資料的 JSON 版，兩者都由 `buildAnalysisExport(range)` 產生。

```markdown
# 2026-12 記帳資料
期間：2026-12-01 ～ 2026-12-31｜匯率：JPY/TWD 0.25、USD/TWD 30（12/31 示例匯率）

## 摘要
- 記帳消費：JPY ¥6,800／TWD NT$2,900／USD $10.00（換算合計 NT$7,550，含固定開銷 NT$2,650）
- 收入：TWD NT$2,000、JPY ¥500
- 預算：¥28 萬目標／¥34 萬試算，計入預算的已花 ¥85,800（含貸款整筆月繳）
- 未分類：16 筆

## 類別合計
| 類別 | JPY | TWD | 換算 TWD | 比例 |

## 固定開銷
| 名稱 | 帳戶 | 原幣 | 換算 TWD |

## 帳戶對帳（有月底資料才有這段）
| 帳戶 | 上月底 | 本月底 | 實際變動 | 記帳變動 | 差額 |

## 交易明細
| 日期 | 帳戶 | 去向 | 類型 | 金額 | 幣別 | 說明 | 類別 | 備註 |
```

所有合計都由 App 算好，AI 不需要自己加總。

### 5.8 即時儀表板（MVP）（W3）

本月：
1. 已花：JPY、TWD、USD 分開顯示，下面一行是換算成 JPY、TWD 的合計，並標示用的匯率和日期
2. 每日可花：兩個預算各顯示一個數字
3. 預算進度條：已花、進度預算、整月預算
4. 類別花費：橫條圖，由大到小；「未分類」也列成一項
5. 每日花費：長條圖（換算成 JPY）

第二階段再加：
6. 各帳戶推算餘額 = 上月底快照 + 本月交易（標示「推算」）
7. Runway（§5.11）

**每個數字都能點開**（W4），會列出：
- 算進去的每一筆交易
- 固定開銷有沒有算進去
- 用了哪個匯率
- 被排除的項目

計算函式一律回傳 `{ value, items, excluded }`。

### 5.9 匯入（MVP：Obsidian；P2：CSV）（W6）

用途：
- MVP：匯入 Obsidian 流水帳
- P2：匯入信用卡、Suica、PayPay 的 CSV 來對帳

**Parser 介面**：
```ts
interface ImportParser {
  id: 'obsidian' | 'card_csv' | 'suica_csv' | 'paypay_csv';
  parse(input: string, ctx: ParseContext): ParseResult;
}
interface ParseResult {
  drafts: DraftTransaction[];
  issues: ParseIssue[];   // 行號、原文、問題種類、建議
}
```

CSV 的欄位對應存在 `settings.import_mappings`，在設定頁可以調整：日期欄、金額欄、店名欄、日期格式、編碼（Shift_JIS 或 UTF-8）、要跳過幾行表頭。**使用者 提供範例檔之前，CSV 只做介面和欄位對應的 UI，不要寫死任何格式。**

**Obsidian parser 支援的寫法**（見示例流水帳）：
- 日期行：`12/10 NT$100`、`12/03 ¥600 ／ NT$300`、`1207`（12 月的簡寫）。日期行上的總額不讀進來，改由系統重算；重算結果不同時列為 issue
- 帳戶 tag 有兩種寫法：獨立一行（`#paypay_card`），或 tag 後面同一行直接接金額（`#suica 400（電車）`）。用 `accounts.legacy_tags` 對應到帳戶
- 幣別前綴：`NTD  300`（在 `#cash` 底下表示現金TWD）、`JPY 12000`，以及中間有多餘空白的 `JPY  12000`
- 收入：`+2000`
- 轉帳：`To #suica`、`To #cash JPY 12000`，以及舊寫法 `To #TWD #LineBank 2000 TWD（代購A）`
- 分組：`- 超市` 沒有金額，下面是 tab 縮排的子項
- 別人付：`- 甜點 朋友A付`、`- 甜點 朋友A付（下次午餐我付抵）`
- 縮排錯位：12/09 的 `\t- 3000 To #suica 儲值` 縮排在一般項目底下。當成同層項目處理，並列一個警告 issue，不擋匯入
- 忽略非流水帳的內容：`[[固定開銷]]`、`> 引言`、空行
- 年份：從使用者選的月份帶入；遇到跨年的日期時要詢問使用者

**匯入流程**：
1. 選格式、選月份，上傳檔案或貼上文字
2. 解析後顯示預覽
3. 和 DB 裡已有的交易配對：日期相同（CSV 可以差 ±1 天）、金額相同、說明或店名相似，就標為「已存在」
4. **所有需要決定的項目列在同一個畫面**，每一項都有決定按鈕
5. 按「確認寫入」後才真正寫入，並建立 `import_batch`
6. 匯入的交易 `category_source = import`，類別先留空，之後在 chat 裡請 AI 分類
7. 在匯入歷史裡可以「撤銷整批」

### 5.10 月底結算（P2）（W7）

1. **貼上餘額**：在一個大文字框直接貼上，例如財報裡「樂天: 240,000」這種條列
   - 用規則解析：每行取「名稱」和「數字」，名稱拿去比對 `accounts.name`、`aliases` 和 `holdings.name`
   - 對不到的行標紅，讓使用者手動選
   - 上個月有、這次沒貼的帳戶也要列出來
   - 確認後存進 `balance_snapshots`
   - 也可以在 chat 裡貼給 AI，由 AI 呼叫 `set_month_end_balances` 完成
2. **匯率**：JPY/TWD、USD/TWD、日期、來源網址。網址預設 `https://rate.bot.com.tw/xrt/all/{YYYY-MM-DD}`，日期預設該月最後一個平日
3. **其他**：LINE Bank 貸款當月利息、當月的投資買賣
4. **逐帳戶對帳表**：

| 帳戶 | 上月底 | 本月底 | 實際變動 | 記帳變動 | 差額 | 處理 |
|---|---|---|---|---|---|---|
| 現金JPY | 50,000 | 60,000 | +10,000 | +11,000 | −1,000 | 去補記／可接受 |

   - 記帳變動 = 這個帳戶本月所有交易的淨額
     - 資產帳戶：收入和轉入為 +，消費和轉出為 −
     - 負債帳戶：刷卡為 +，繳款為 −
   - 差額 = 實際變動 − 記帳變動。差額的絕對值超過門檻（預設 JPY 500、TWD 100）就標黃
   - 「去補記」會跳到記帳畫面，並帶入該帳戶；「可接受」會寫入 `reconcile_notes`
   - 證券帳戶不比對記帳變動，改顯示市值變化
5. **總結算**：各幣別的資產、負債、淨額和月差，總淨資產（換算成 TWD），倒推開銷，吻合度
6. **月報**：由 AI 透過 MCP `save_month_report` 寫入，或在網頁上手動填寫。網頁上每段都可以編輯
7. **缺資料時不能設為 final**，並列出缺了哪些資料

**公式**（純函式，附測試）：
```
淨資產(幣別)   = Σ資產 − Σ負債
總淨資產 TWD   = TWD淨 + JPY淨 × JPY/TWD + USD淨 × USD/TWD
投資帳面變化   = Σ(本月市值 − 上月市值 − 本月買入 + 本月賣出)
匯率影響       = Σ外幣 上月外幣淨資產 × (本月匯率 − 上月匯率)
倒推開銷       = 收入 + 投資帳面變化 + 匯率影響 − 淨資產增加
吻合度         = 1 − |記帳開銷 − 倒推開銷| ÷ 記帳開銷
記帳開銷(TWD)  = JPY消費×匯率 + TWD消費 + USD消費×匯率 + 固定開銷(換算TWD) + 貸款利息
```

> 11 月驗算示例
> - 收入 NT$40,000，投資帳面變化 −NT$20,000，匯率影響 NT$0，淨資產減少 NT$18,000。
> - 倒推開銷 NT$38,000，記帳開銷 NT$40,000，吻合度 95%。

**月報匯出**：一鍵複製成 Markdown，包含摘要、帳戶對帳及 §5.7 的交易明細表。

### 5.11 Runway（P2，顯示在儀表板和趨勢頁）

因為預算已經包含所有支出（含貸款月繳），Runway 改用單一資金池：

| 資金池 | 金額來源 | 每月流出 |
|---|---|---|
| 全部現金 | JPY、TWD、USD 的現金類資產 − 現金類負債（信用卡、代購），換算成 JPY。不含證券、不含貸款本金餘額 | 月預算（¥28 萬目標／¥34 萬試算各算一次） |

- 下方列出各幣別的組成，方便看哪個幣別先用完（例：台幣淨現金 NT$70,000）。這一欄只是參考，不另外算月數
- 月數 = 金額 ÷ 每月淨流出，顯示成「x.x 個月（YYYY/M 上／中／下旬）」
- 「有固定收入」開關：從 `settings.recurring_income_scenarios` 選；淨流出 ≤ 0 時顯示「不會用完」
- 證券不算現金，另外標示

### 5.12 財務趨勢（P2）（W8）

- 表格，每月一列：淨資產、變化、JPY 淨額、TWD 淨額、USD、台股、貸款餘額、收入、記帳開銷、結餘、結餘率、吻合度
- 圖表：淨資產折線圖、收入 vs 開銷長條圖、台股市值折線圖
- Runway 表
- 匯出成 Markdown，或匯出給 AI

---

## 6. 計算原則

- 不捏造數字：缺資料就顯示「缺：xxx」，不用 0 代替
- 所有計算都能追溯到交易（§5.8）
- 換算時一定標示匯率的來源和日期
- 只在顯示時才四捨五入：JPY、TWD 顯示整數，USD 顯示兩位小數，都加千分位逗號
- AI 只負責分類、建議和撰寫文字，**所有數字都由純函式計算**，經由網頁或 MCP 提供

---

## 7. 測試（Vitest，放在 `src/domain/**/*.test.ts`）

Fixture：
- `test/fixtures/synthetic/` 內的示例流水帳、固定開銷與餘額供公開測試和手動試用。
- `test/fixtures/private/` 內的本機 fixture 供歷史回歸測試。每組測試在所需檔案齊全時執行。

必測：
1. **Obsidian parser**：解析示例流水帳後比對手算日總額。日期列漏列的消費要保留並提示差異
2. **parser 邊界情況**：12 月簡寫、分組、別人付、跨幣別轉帳、縮排錯位、`#cash` 底下的 `NTD`
3. **parseEntryLines**：單行、多行、`金額 說明` 和 `說明 金額` 兩種順序、換匯的兩個金額、別人付、沒有金額的行
4. **去向對應 type**：消費、收入、帳戶三種去向，分別存成對的 type
5. **budgetStatus**：超前、剛好、超過整月、月初第 1 天、月底最後一天、2 月、未分類計入
6. **每日可花**：剩餘天數要包含今天
7. **固定開銷**：改價後舊月份不變；有 `fixed_cost_id` 的交易不重複計算
8. **MCP 工具**：
   - `add_transactions` 帳戶對不到時整批拒絕
   - `classify_transactions` 不覆蓋 `category_source = user`
   - 每次寫入都會產生 audit log
   - 沒有 token 的請求一律 401
9. **帳戶記帳變動**（P2）：資產和負債帳戶的正負號；§5.10 的現金JPY 示例差額為 −¥1,000
10. **月底公式**（P2）：用 §5.10 的示例輸入比對驗算值
11. **Runway**（P2）：用示例淨現金手算兩個預算下的可支撐月數，寫進測試

---

## 8. 部署

1. `wrangler.jsonc`：
   - 一個 Worker，`assets.directory = ./dist`、`not_found_handling = single-page-application`
   - 路由：`/api/*`、`/mcp`、`/oauth/*`
   - KV binding `OAUTH_KV`
   - MCP 需要的 Durable Object binding（依 `agents` 套件文件設定）
2. `wrangler secret put SUPABASE_SERVICE_ROLE_KEY`、`OAUTH_COOKIE_SECRET`；`SUPABASE_URL`、`SUPABASE_ANON_KEY` 放在 `vars`
3. Supabase：用 `supabase db push` 套用 migration；Auth 的 Site URL 設成 Worker 網址，並關閉註冊
4. GitHub Actions：push 到 main → `vitest run` → `vite build` → `wrangler deploy`
5. 在 claude.ai 的「Settings → Connectors → Add custom connector」填入 `https://<worker>/mcp`，然後走完 OAuth 登入
6. P2：設定 `triggers.crons = ["0 9 1 * *"]`，每月 1 日抓上個月最後一個營業日的匯率

---

## 9. 實作順序

**MVP**
1. 專案骨架、Supabase migration（§3 的所有表與 RLS）、seed 資料、登入
2. `src/domain/`：`parseEntryLines`、日總額、`budgetStatus`、每日可花、Obsidian parser，全部先寫測試
3. 記帳畫面（W1）、交易列表（W5）、編輯畫面（W2）
4. 匯入 Obsidian 流水帳
5. 儀表板與 trace（W3、W4）
6. MCP server + OAuth（§5.6 的前 7 個工具）
7. 匯出給 AI、固定開銷、設定頁

**第二階段**
8. 月底結算：貼上餘額、逐帳戶對帳、MCP 月底工具（W7）
9. 月報編輯與匯出
10. 財務趨勢與 Runway（W8）
11. CSV 匯入（拿到範例檔之後）
12. 匯率 Cron

**MVP 完成的定義**：
- 在手機上選帳戶、輸入 `午餐 1200`、按送出，整個流程 10 秒內完成
- 一次貼 5 行可以一次存好；換匯用兩個金額可以正確存檔
- 在 claude.ai 說「把這週未分類的分一分」，回到網頁重新整理後，類別已經補上，而且可以在 audit log 裡撤銷
- 匯入示例流水帳後，每日總額和手算結果一致
- 預算超前時出現警告，沒有超前時完全不出現

---

## 10. 不在範圍內

- 銀行／信用卡 API、email 收據、OCR
- 多使用者
- 離線模式、推播通知
- App 內建 AI 或 Anthropic API
- 精確格式的 Obsidian 匯出

---

## 11. 設計決策的演變

| 原 prompt | 現在 | 理由 |
|---|---|---|
| 單一輸入框打自然語句，解析帳戶和類別後逐筆確認 | 一個畫面：選帳戶和去向，輸入框可以一次寫多筆，送出後直接存 |使用者平常只記項目、帳戶、金額 |
| 類別、帳戶不確定時要問 | 帳戶用選的，不會不確定；類別留空，之後由 AI 透過 MCP 分類 | 同上；AI 不需要每筆都即時呼叫 |
| 預算「包含房租與固定開銷」 | 預算包含所有支出：旅遊、TWD／USD 固定開銷、貸款整筆月繳都算 |使用者的決定（Q1） |
| 匯率先手動、可選 Cron | 每月底做報表時更新一次；當月用上個月底的匯率 |使用者的決定（Q2） |
| 消費、收入、轉帳分開處理 | 用同一個「去向」選擇：消費、收入或某個帳戶 | 介面越簡單越好 |
| 流水帳要精確匯出成 Obsidian 格式 | 列表用一般 App 樣式，帳戶顯示成 label；匯出改成給 AI 分析用 | Obsidian 格式只是因為在 Obsidian 裡記才這樣寫 |
| 散文段落不自動產生 | 在 chat 裡由 AI 透過 MCP 寫入月報 | 分類和總評本來就仰賴 AI |
| 月底逐一輸入各帳戶餘額 | 直接貼上原文，逐帳戶比對實際變動和記帳變動 |使用者實際的月底流程 |
| 交易 type 有 6 種 | 4 種 + refund；代墊收回和代購都算 transfer | 財報裡的代購A本來就是負債帳戶 |
| 帳戶只有記帳用的 12 個 | 加入只出現在月底快照的帳戶、持股、貸款、代購 | 月底結算需要區分現金、投資與負債 |
| 沒提到固定開銷出現在流水帳時怎麼辦 | 用 `fixed_cost_id` 排除日總額和記帳開銷 | 已連結固定開銷的交易由固定開銷計算一次 |
| Next.js 或 SPA 二選一 | SPA + Hono，同一個 Worker 也提供 MCP | §2 |
