# 記帳 App

手機版記帳、Obsidian 匯入、預算儀表板、固定開銷、分析匯出與 MCP。日期以 `Asia/Tokyo` 為準。金額在 Supabase 用 `numeric` 儲存，在 TypeScript 用 `decimal.js` 計算。

## 本機開發

需要 Node.js 22.19 以上。可使用 Node.js 22 或 24 LTS。

```sh
npm install
npm run dev
```

沒有前端 Supabase 設定時，Vite 使用瀏覽器內的示例資料（`src/data/seed.json`）。在「更多 → 匯入 Obsidian」選 2026 年 12 月，再貼上或上傳[示例流水帳](test/fixtures/synthetic/2026-12-journal.md)。處理預覽中的待確認事項後即可寫入。重匯同一份流水帳時，既有交易會標為「已存在」並略過。重整頁面會清除記憶體資料的變更。

### 用 MCP Inspector 測試

```sh
npm run dev:worker
# 或先建置，再直接啟動 Wrangler
npm run build && npx wrangler dev --var ENVIRONMENT:development
```

當 `ENVIRONMENT=development`、沒有設定 `SUPABASE_URL` 和 `SUPABASE_ANON_KEY`，且請求使用 loopback 位址時，`/mcp` 使用記憶體資料並略過 OAuth。同一個本機 Worker 的網頁和 MCP 共用這份資料，Worker 重啟或 Durable Object 重新載入時會重建。若也要讓網頁使用記憶體資料，建置前請清除 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY`。

在另一個終端執行 `npx -y @modelcontextprotocol/inspector`，開啟它顯示的網址。Transport Type 選 **Streamable HTTP**，URL 填 `http://127.0.0.1:8787/mcp`（若 Wrangler 使用其他連接埠，請改成實際值）。按 **Connect**，在 **Tools** 列出七個工具。

```json
{"items":[{"date":"2026-12-12","account":"PayPay Card","amount":1200,"description":"測試午餐"}]}
```

用上面的參數執行 `add_transactions`。接著在同一個 Wrangler 網站開「更多 → MCP 操作紀錄」，找到這次操作並撤銷。用 `list_transactions` 查該日期，可確認交易已移除。

### 測試與打包

```sh
npm run typecheck && npx vitest run && npm run build
npx wrangler deploy --dry-run
```

示例 fixture 位於 `test/fixtures/synthetic/`，每次執行 Vitest 都會驗證日消費、匯入與撤銷、匯出、預算和 MCP。本機歷史回歸測試會檢查各套件需要的檔案是否存在於 Git 忽略的 `test/fixtures/private/`，缺少檔案時會跳過該套件。歷史流水帳、餘額、原始資料、種子及驗算值都保存在該目錄。

## Supabase 設定

1. 建立 Supabase 專案，啟用 Email provider 並關閉公開註冊。從 Authentication 建立帳號並確認電子郵件。Magic Link 郵件範本需保留 `{{ .ConfirmationURL }}`，讓 Supabase 完成驗證後帶 PKCE code 回到 Worker。
2. 使用 `supabase init` 建立 CLI 設定、`supabase link --project-ref '<PROJECT_REF>'` 連結專案，再執行 `supabase db push --remote`。也可在 SQL Editor 依序套用 [migrations](supabase/migrations)。
3. 在 SQL Editor 把已開通帳號加入白名單。每次授權和資料存取都會同時核對 UUID 與 email。

   ```sql
   insert into private.allowed_users (email, user_id)
   select lower(email), id
   from auth.users
   where lower(email) = lower('<ALLOWED_EMAIL>')
   on conflict (email) do update set user_id = excluded.user_id;
   ```

4. 在 SQL Editor 執行所需的種子檔。示範資料庫用 [`supabase/seed.sql`](supabase/seed.sql)，其中帳戶配置、固定開銷金額和匯率均為示例。正式資料庫使用你自己的 `supabase/seed.local.sql`，該檔由 Git 忽略。兩份種子都需要先完成白名單設定。若用本機 Supabase stack，先將 CLI 設定的 `[db.seed].enabled` 設為 `false`，再依上述順序建立帳號及種子資料。
5. 在 **Authentication → URL Configuration** 設定正式 Site URL，並把 `https://<WORKER_HOST>/login` 和 `https://<WORKER_HOST>/oauth/callback` 加入 Redirect URLs。如果 Vite 本機也要登入，再加入實際的本機 `/login` 網址。
6. 在 `.env.local` 設定前端變數後重新建置。

   ```dotenv
   VITE_SUPABASE_URL=<SUPABASE_PROJECT_URL>
   VITE_SUPABASE_ANON_KEY=<SUPABASE_ANON_KEY>
   ```

參考 [Supabase Magic Link](https://supabase.com/docs/guides/auth/auth-email-passwordless) 和 [Supabase 郵件範本](https://supabase.com/docs/guides/auth/auth-email-templates)。

## Cloudflare Workers 與 MCP OAuth

1. 登入 Wrangler，建立 OAuth KV namespace。把輸出的 ID 填入 [wrangler.jsonc](wrangler.jsonc) 的 `OAUTH_KV`，替換全零佔位值。

   ```sh
   npx wrangler login
   npx wrangler kv namespace create OAUTH_KV
   ```

2. 設定 Worker secrets。前端的 Vite 變數和 Worker 的 secrets 都要設定，正式環境使用 `ENVIRONMENT=production`。

   ```sh
   printf '%s' '<SUPABASE_PROJECT_URL>' | npx wrangler secret put SUPABASE_URL
   printf '%s' '<SUPABASE_ANON_KEY>' | npx wrangler secret put SUPABASE_ANON_KEY
   printf '%s' 'https://<WORKER_HOST>/mcp' | npx wrangler secret put MCP_RESOURCE
   ```

3. 使用前端環境變數執行 `npm run build`，再執行 `npx wrangler deploy`。網站和 connector 使用相同的 Worker 網域。確認 `/api/health`、`/transactions`、`/mcp` 與 `/.well-known/oauth-authorization-server` 可從該網域存取。未授權時 `/mcp` 應回傳 OAuth challenge。
4. 以白名單帳號完成一次 magic link 登入、connector 授權和工具呼叫。確認未列入白名單的帳號無法完成授權。讓 Supabase access token 到期後從同一 connector 再呼叫工具，確認 refresh 及 RLS 仍然生效。

OAuth provider 把 Supabase access token 和 refresh token 加密存入 OAuth grant props。OAuth 權杖由 `OAUTH_KV` 管理。Worker 在 Supabase access token 到期時透過每個 grant 的 Durable Object 序列化 refresh，以 anon key 加上使用者 JWT 查詢，交由 RLS 判斷權限。授權流程使用 [Cloudflare Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider) 和 [Cloudflare McpAgent](https://developers.cloudflare.com/agents/model-context-protocol/apis/agent-api/)。

### 在 claude.ai 加入 connector

1. 到 **Customize → Connectors → + Add → Add custom connector**。Team 或 Enterprise 方案由組織 Owner 從 **Organization settings → Connectors** 新增。
2. 輸入 `https://<WORKER_HOST>/mcp`。選 **OAuth** 和 **Automatic registration (DCR)**。
3. 新增後按 **Connect**。在授權頁同意讀寫記帳資料，填入白名單 email。用同一個瀏覽器開啟 Supabase 登入連結。回到 Claude 後，在對話的 **+ → Connectors** 啟用它。  
   [Claude 自訂 connector 說明](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

### 典型用法

- 「把這週未分類的分一分」會先用 `get_reference` 讀取帳戶和類別，再用 `list_transactions` 的 `only_unclassified` 查交易，最後用 `classify_transactions` 寫回。手選的類別會保留。
- 「11/07 午餐 1200 PayPay Card，抵 11/06 朋友A付的晚餐」會用 `add_transactions` 記午餐，再用 `update_transaction` 補上 `offset_note`。
- 需要撤銷時，在網頁「更多 → MCP 操作紀錄」查看變更前後的內容並撤銷。若交易在操作後又被修改，先檢查最新資料。
- 月底貼餘額、逐帳戶對帳及月底月報工具規劃在 P2。
