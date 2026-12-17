# 门户注册加固：人机验证（Turnstile）+ 按 IP 限流

写于 2026 Dec 17。适用于统一登录门户 **login.roboticscenter.ai**（本仓库）。注意：my.roboticscenter.ai 是 ERP 的客户门户，不是本仓库。开关：`CAPTCHA_AUTH_ENABLED`，默认关。

## 背景

2026 Dec 08–16 有人用脚本批量注册账号（euploading.com），用自己的域名收确认邮件，然后试探公司域名注册、改邮箱、对内部应用做 OAuth 授权。已上线：官网 #742（before-user-created hook 拒绝公司域名），另有改邮箱 trigger + 域名黑名单在做。本次在门户上补人机验证和按 IP 限流。

## 为什么在应用层做，而不打开 Supabase 自带的 captcha

Supabase 后台的 captcha（Authentication → Attack Protection）对整个 hynhx 项目生效。ERP 的员工登录链接、客户门户登录链接、服务端发 OTP、prod-monitor 密码登录都走同一个项目，且都不带 token，打开后会全部失败。所以：**不要打开 Supabase 的 captcha**。改为门户自己在服务端校验 Turnstile，校验通过后再调 Supabase。

## 改了什么（开关打开后）

| 入口 | 之前 | 之后 |
|---|---|---|
| 注册（`/` 的"Create account"） | 浏览器直接调 `supabase.auth.signUp` | 浏览器取 Turnstile token → `POST /api/auth/signup` → 服务端校验 token + 按 IP 限流 → 服务端调 `signUp` |
| 重发确认邮件 | 浏览器直接调 `supabase.auth.resend` | `POST /api/auth/resend`，同上 |
| 找回密码（`/forgot-password`） | 浏览器直接调 `resetPasswordForEmail` | `POST /api/auth/recover`，同上 |
| 密码登录 | 浏览器直接调 `signInWithPassword` | **不变**，没有 captcha；按 IP 限流用 Supabase 自带的（见 (c)） |
| Google 登录、改密码、OAuth 授权页 | — | 不变 |

门户没有"修改邮箱"的入口。

细节：

- 每个接口每 IP 每 10 分钟 5 次，超出返回 429。计数在服务器实例内存里（门户没有自己的数据库），只能挡住打在同一个实例上的请求；跨实例的共享限流用 (b) 的 Vercel Firewall 规则。
- 缺 token 或 token 无效返回 400；没配 `TURNSTILE_SECRET_KEY` 或连不上 Cloudflare 返回 503。宁可拒绝也不放行。
- 只接受本站发起的请求（Origin 必须是门户自己），跨站 POST 返回 403。
- 确认链接和重置链接照旧回到 `/auth/callback`。服务端调用同样走 PKCE，code verifier cookie 写在接口的响应里，所以在同一个浏览器里打开链接即可完成。
- 开关关闭时：页面 HTML、CSP 头、浏览器发给 Supabase 的请求都和之前逐字节一致，三个接口返回 404。测试见 `tests/captcha-auth.test.tsx`，快照是改动前从 main 渲染的。
- 开关打开时，CSP 会多放行 `https://challenges.cloudflare.com`：script-src、connect-src、frame-src 三项。CSP 在构建时生成，所以改开关后必须重新部署。

## 这层防线挡不住什么（要知道）

anon/publishable key 是公开的。脚本可以不经过门户，直接 POST `https://hynhxfggrgpuxdvtnvch.supabase.co/auth/v1/signup`、`/resend`、`/recover`，完全绕过这里的 captcha 和限流。门户的改动只能挡住通过门户页面和接口来的流量。

堵直连的办法是**注册票（signup_ticket）**，分两半：

- **门户（本仓库，已做）**：`/api/auth/signup` 在 Turnstile 通过之后签一张票，放进 `user_metadata.signup_ticket`。格式写在 `lib/auth/signup-ticket.ts` 的注释里：`v1.<签发秒数>.<HMAC-SHA256 十六进制>`，HMAC 覆盖小写邮箱和签发时间，30 分钟内有效。密钥是服务端环境变量 `SIGNUP_TICKET_SECRET`。
- **hook（`RoboticsCenter/rcsv-website` #760，扩展 #742 的 before-user-created hook）**：合并后先是 **report 模式**（只记录 verdict，照常放行），以后再决定切到 enforce（邮箱注册没有有效票就拒绝）。hook 从 Supabase Vault 的 **`signup_ticket_hmac_key`** 读密钥，它必须和这里的 `SIGNUP_TICKET_SECRET` **是同一个值**。
  - 不需要票：Google 等 OAuth 新用户（provider 不是 email）；管理员 API `createUser` 建的用户（Supabase Auth 在这条路上根本不调 hook）。
  - **需要票**：`/signup`、邮件登录链接建号（`signInWithOtp` 且 `shouldCreateUser`，不论 anon key 还是 service key）、管理员邀请、`generate_link`。在真实 Supabase Auth 上实测，这几条路给 hook 的数据除了 id、邮箱、时间外完全一样，hook 分不出 ERP 发的 OTP 和脚本直连的 OTP，所以 **ERP 的 OTP 建号不能豁免**。enforce 之前 ERP 要先改三处（`portal-signup.service.ts`、`portal-onboard-batch.ts` 改成先 `admin.createUser` 再发 `shouldCreateUser: false` 的链接，或在服务端签票；`PortalLogin.tsx` 浏览器直连建号要先打开 `PORTAL_SIGNUP_REVIEW` 走服务端表单）。详见 rcsv-website 的 `docs/auth-hardening.md`。

**hook 开始强制之后，所有不经过门户 `/api/auth/signup` 的邮箱注册都会被拒**，包括门户开关关闭时浏览器直连的注册、官网自己的注册表单（统一登录关闭时才会出现）。所以 hook 必须在门户开关打开、`SIGNUP_TICKET_SECRET` 两边都配好之后才能强制，顺序见 (e)。

## 早上的操作步骤（Stela）

### (a) Cloudflare 建 Turnstile 站点

1. Cloudflare dashboard → 左侧 **Turnstile** → **Add widget**。
2. Widget name：`RC portal auth`。
3. Hostnames：`login.roboticscenter.ai`（只加门户；**不是** my.roboticscenter.ai。填错的话控件在门户上加载失败，开关一开所有注册都会失败）。
4. Widget mode：**Managed**。Pre-clearance：不开。
5. 创建后记下 **Site Key** 和 **Secret Key**。Secret 只放进 Vercel，不要贴到聊天、邮件或代码里。

### (b) Vercel Firewall 共享限流（门户项目）

Vercel → 门户项目 → **Firewall** → **Configure** → **New Rule**：

- Name：`auth POST per IP`
- If：Request Path **starts with** `/api/auth/`，并且 Method **equals** `POST`
- Then：**Rate Limit**，Fixed window，**60 秒 10 次**，按 **IP** 计，超出动作 **Deny**（返回 429）
- 保存后点 **Review Changes → Publish**。

如果当前套餐没有 Rate Limit 选项，跳过这一步；代码里的单实例限流仍然有效。

### (c) Supabase 自带限流（整个 hynhx 项目，不需要改任何客户端）

Supabase → hynhx → **Authentication → Rate Limits**。先看当前值；这些限额是按 IP 计、全项目共享的，所以先确认不会卡住 ERP：

1. 先查 ERP 的正常量：Supabase → **Logs → Auth**，看最近 7 天 `/otp` 请求。员工都在办公室时，大家共用一个出口 IP，找出同一 IP 在任意 5 分钟内的最高请求数。
2. 再按下表设置：

| 项目 | 建议值 | 说明 |
|---|---|---|
| Sign-ups and sign-ins（每 5 分钟每 IP） | **20**；如果第 1 步看到的峰值超过 10，就设为峰值的 2 倍 | 默认 30。覆盖密码登录、注册、OTP 请求。门户密码登录在浏览器端，看到的是真实 IP，按 IP 限流就靠这一项。注意：门户的注册、重发、找回现在从 Vercel 服务器发起，共用 Vercel 出口 IP；正常每天只有几次，20 足够。 |
| Token verifications（每 5 分钟每 IP） | 保持 30 | 点邮件链接、输入验证码。压低会误伤办公室。 |
| Token refreshes（每 5 分钟每 IP） | 保持 150 | 压低会让正常用户掉线。 |
| Emails sent（每小时，全项目） | 保持当前值 | 全项目总量，ERP 登录链接也算在内，不要调低。 |
| Anonymous users | 保持当前 | 不使用匿名登录。 |

3. 第二天看一眼 ERP prod-monitor 和员工登录有没有出现 429（`over_request_rate_limit`）。如果有，把 Sign-ups and sign-ins 调回 30。

### (d) 门户 Vercel 环境变量

先在 **Preview** 环境演练（用 Cloudflare 官方测试 key，永远通过）：

| 变量 | Preview 值 | Production 值 |
|---|---|---|
| `TURNSTILE_SITE_KEY` | `1x00000000000000000000AA` | (a) 的 Site Key |
| `TURNSTILE_SECRET_KEY` | `1x0000000000000000000000000000000AA` | (a) 的 Secret Key（勾选 Sensitive） |
| `SIGNUP_TICKET_SECRET` | 随便一串测试值 | 新生成的随机值（见下），勾选 Sensitive |
| `CAPTCHA_AUTH_ENABLED` | `true` | `true`（最后设） |

`SIGNUP_TICKET_SECRET` 在本机生成：`openssl rand -hex 32`。**同一个值**还要存进 hynhx 的 Supabase Vault，名字是 `signup_ticket_hmac_key`（SQL Editor：`select vault.create_secret('<同一个值>', 'signup_ticket_hmac_key', 'Same value as the portal SIGNUP_TICKET_SECRET');`）。两边不一致时，报告里带票的注册都是 `bad_signature`，hook 一旦强制就会全部拒掉。不要贴到聊天、邮件或代码里。没设这个变量时，注册照常进行但不带票（日志里会有 `SIGNUP_TICKET_SECRET is not set`），hook 一旦强制就会拒绝。

四个变量都只在服务端读取，不需要 `NEXT_PUBLIC_`。但 CSP 是在构建时生成的，所以设完必须 **Redeploy**。

### (e) 顺序

1. 合并本 PR（开关关，线上不变）。
2. 做 (a)。
3. 在 Preview 设测试 key 和开关，Redeploy 一个 preview，走一遍：注册（外部邮箱）→ 收确认邮件 → 点链接登录 → 重发确认 → 找回密码 → 密码登录。浏览器 Console 不能有 CSP 报错。
4. Production 设好 `TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY`、`SIGNUP_TICKET_SECRET`，再设 `CAPTCHA_AUTH_ENABLED=true`，Redeploy。
5. 在 login.roboticscenter.ai 重复第 3 步的测试，并从 www.roboticscenter.ai 点"登录"走一遍统一登录。在 Supabase → Authentication → Users 里打开刚注册的测试账号，raw user metadata 里应该有 `signup_ticket`（以 `v1.` 开头）。
5b. hook（rcsv-website #760）合并后是 report 模式。把同一个 `SIGNUP_TICKET_SECRET` 存进 Vault 的 `signup_ticket_hmac_key`，过一天看 `public.auth_signup_ticket_events`：门户注册应该是 `ok`。ERP 那三处改完之后，才考虑切 enforce（`update public.auth_signup_ticket_config set mode = 'enforce' …`）。切换后再测：门户注册成功；Google 新用户登录成功；ERP 员工登录链接和客户门户登录链接成功。任何一项失败就切回 `report`（立即生效，不用部署）。
6. 做 (b)。
7. 按 (c) 的第 1 步查完 ERP 的峰值后，再调 Supabase 限流。
8. 回滚：**先把 hook 切回 `report`**（`update public.auth_signup_ticket_config set mode = 'report' …`），否则关掉门户开关后浏览器直连的注册会全部被拒。然后把 `CAPTCHA_AUTH_ENABLED` 改为 `false` 后 Redeploy，或者在 Vercel 上直接 **Instant Rollback** 到上一个部署。Supabase 的 captcha 本来就没开，那边不用回滚。
