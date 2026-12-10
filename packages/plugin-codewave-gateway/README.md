# @daluo/plugin-codewave-gateway

把 CodeWave 测试环境的模型接进大罗。装好后在 daluo 的设置里选 **CodeWave 测试环境**，
即可用 `dsh-flash` / `deepseek-flash` / `dsh-v4-flash` / `glm-5.3` / `glm-5.3-flash` /
`qwen3.7-plus` / `qwen3.7-flash` / `cl-fast`。

**每个使用者用自己的 CodeWave 登录态**，插件包里不含任何凭据。

```
大罗 ──(占位 key)──> 127.0.0.1:8787/v1 ──(你的 SSO_TOKEN)──> codechat.codewave-test.163yun.com/api/v1
```

## 能力

插件有两半：

1. **本地 OpenAI 兼容代理**（`src/proxy.ts`，由插件 spawn 成子进程）：
   - `GET /healthz`：令牌状态（有没有、过期时间、账号）、上游地址、模型清单；**绝不回显令牌**。
   - `GET /v1/models`：OpenAI list 形状的模型清单。
   - `POST /v1/chat/completions`：转发到上游 `/api/v1/...`，SSE 流式响应**原样透传**。
   - 从 `~/.wave/auth.json`（CodeWave 官方 IDE/CLI 维护）读 `SSO_TOKEN`；**每个请求重读一次**，
     所以 IDE 里换账号后**下一个请求**就生效，不用重启代理或大罗。
   - 过期前用 `SSO_REFRESH_TOKEN` 续期，并**原子写回** `~/.wave/auth.json`（tmp + fsync + rename，
     0600）。刷新期间若发现文件已被别人改过（换账号 / IDE 自己刷新），**丢弃本次刷新结果**，
     不把旧账号的令牌写回去。
   - 只监听 `127.0.0.1`。
2. **provider 引导**（`src/provider.ts`）：插件启动时，若大罗用户配置
   `<XDG_CONFIG_HOME 或 ~/.config>/daluo/config.json` 里还没有 `id` 为 `codewave` 的 provider，
   就追加一条指向本地代理的 provider（`apiKey` 是占位值 `codewave-local`）。
   **已有就一个字段都不动**（幂等：用户改过的 name/baseUrl/models 优先）；
   保留文件里其它未知字段、其它 provider、`activeProviderId`、`trustedDirs`；
   坏 JSON **不覆盖**，只 warn。

页面侧只贡献**一行设置**（`spec/plugin-ui.md` 的 toggle）：「CodeWave 本地网关」。
打开 = 起本地代理子进程，关闭 = SIGTERM 收掉；卸载插件时子进程一并收口。
start/stop 共用操作队列，调用时即记录最后一次意图；并发 toggle 最终以最后一次为准（#126）。

## 与 dsh 版的差异

| | dsh 版（`dsh-codewave-gateway`） | 大罗版（本包） |
|---|---|---|
| provider 注册 | `cordis.patch.yml` 改 `llm-pi-ai.config.providers`（分层 patch，profile 层会整体替换，需要额外脚本补写） | 插件**幂等写**用户配置 `~/.config/daluo/config.json` 的 `providers`（没有 patch 层，不需要补写脚本） |
| 进入模型选择器 | 重启 DSH 后在模型列表里选 | 重启大罗后在设置里选「CodeWave 测试环境」（或写 `activeProviderId`） |
| 页面 | dsh 客户端卡片 | **无客户端卡片**，只有一行 toggle（设置行：`spec/plugin-ui.md`） |
| 本地代理 | `server.mjs`，独立进程（LaunchAgent 或插件拉起） | `src/proxy.ts`（严格 TS，行为一致），由插件 spawn / 收口 |
| 端口被占 | 后起的实例直接退出（假定复用） | 先探测 `/healthz`：已健康 ⇒ 不报错、设置行 note 标「由已运行的实例提供」；不健康 ⇒ warn 可行动提示 |

## 安装 / 使用

前提：这台机器登录过一次 CodeWave（开过 IDE 或跑过 `wave`），即存在 `~/.wave/auth.json`。

1. 在 `~/.config/daluo/plugins.ts`（或 cwd 下的 `daluo.plugins.ts`）里加一行，
   `name` 写本包的**绝对路径**（插件可以放在仓库里直接跑，不需要构建）：

   ```ts
   export default [
     {
       id: 'codewave-gateway',
       name: '/绝对路径/daluo/packages/plugin-codewave-gateway/src/index.ts',
       config: { port: 8787 },
     },
   ]
   ```

2. 重启大罗。插件会：起本地代理 → 把 `codewave` provider 写进用户配置（若还没有）。
3. 在大罗设置里把当前提供方选成「CodeWave 测试环境」（这一步等价于把 `activeProviderId`
   改成 `codewave`；插件**不**替你切当前提供方）。
4. 自检：

   ```bash
   curl -s http://127.0.0.1:8787/healthz
   ```

   返回里 `auth.expiresAt` 是令牌过期时间、`auth.user` 是账号、`models` 是模型清单。

### config 字段

| 字段 | 缺省 | 说明 |
|---|---|---|
| `port` | `8787`（或 `WAVE_PROXY_PORT`） | 本地代理端口。provider 的 `baseUrl` 按它生成，改端口后若 provider 已存在需手工改 `baseUrl`（或删掉该 provider 再重启）。 |
| `host` | `127.0.0.1`（或 `WAVE_PROXY_HOST`） | 监听地址。**不建议改**：代理手里有你真实的令牌。 |
| `autoProvider` | `true` | `false` = 不写用户配置（只用代理，provider 手工配）。 |
| `providerId` | `codewave` | 写入的 provider id。 |
| `providerName` | `CodeWave 测试环境` | 写入的 provider 显示名。 |
| `models` | 代理的缺省清单 | 覆盖模型清单（子进程的 `/v1/models` 与 `/healthz` 都会显示它）。 |

代理自身还认 dsh 版同名的环境变量（便于迁移）：`WAVE_PROXY_PORT` / `WAVE_PROXY_HOST` /
`WAVE_SERVER_URL` / `WAVE_GATEWAY_KEY` / `WAVE_MODELS`。**配置优先走插件 `config`**——
环境变量只在没有写 config 字段时兜底。

## 安全边界

- **真令牌只出现在本机代理进程内存里**：大罗侧拿到的 provider `apiKey` 是占位值
  `codewave-local`，代理转发时才替换成 `~/.wave/auth.json` 里的真令牌。
- 代理**只监听 127.0.0.1**，不对外提供端口；`/healthz` 只回「有没有令牌 / 过期时间 / 账号」，
  **绝不回显令牌**（判据：响应 JSON 里不含 `SSO_TOKEN` / `SSO_REFRESH_TOKEN` 的任何字节）。
- 刷新写回 `auth.json` 用同目录 tmp + fsync + rename（0600），不会留下半截 JSON，
  也不会在写入过程中出现宽权限窗口。
- 代理自身的 `WAVE_GATEWAY_KEY` 是**可选的本地门闩**（客户端要带同一个 key 才能用代理），
  不是凭据；它不参与上游认证。
- 本包运行时**零依赖**：`package.json` 没有 `dependencies`，源码只 import `node:` 内置模块。
  因此它可以在任意已安装的大罗下被绝对路径加载，不会跟宿主的依赖版本绑定。

## 已知限制

- **provider 不会自动改端口**：如果你先用 `port: 8787` 写入了 provider，之后改成别的端口，
  用户配置里那条 provider 的 `baseUrl` 仍是旧端口（幂等语义要求「用户配置优先」）。
  手工改 `baseUrl` 或删掉该 provider 再重启即可。
- **`activeProviderId` 不由插件切换**：装好之后要在设置里选一次；插件不替用户改「当前用哪个」。
- **不管理别人的实例**：若端口上已有一个健康的同款代理（例如上一个进程还没退），插件会复用它
  并在设置行 note 里标注「由已运行的实例提供」；但关闭开关 / 卸载插件**不会**杀掉那个实例。
- **CodeWave 正式环境**：改 `WAVE_SERVER_URL` 即可（插件 config 没有单独字段，走环境变量）。
- 若 refresh token 也过期（长期没开 CodeWave），代理会回 502 提示重新登录；
  开一次 CodeWave IDE 或跑一次 `wave` 即可。

## 测试

```bash
npx vitest run packages/plugin-codewave-gateway/test
```

判据全部**真起服务**：临时端口 + 假上游 HTTP server + 临时 auth 文件（不依赖真实 `~/.wave`），
覆盖代理的 healthz/models/JSON/SSE/刷新/丢弃刷新/本地 key/404/EADDRINUSE、provider 的合并语义
（幂等、保留未知字段、坏 JSON 不覆盖、0600、XDG 路径），以及插件真起子进程、toggle 起停、
disposer 收口、端口复用。
