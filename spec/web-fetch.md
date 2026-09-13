# web_fetch：联网抓取 + SSRF 防护（工具对齐批次 2）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode WebFetch / dsh & sirius-base web_fetch。web_search **不引第三方 provider**（无 key 时建了只能自证是壳）；**后续切官方模型**（服务端自带搜索）时按模式 2 接。

## Problem Statement

agent 需要获取网页/接口内容（查文档、看远端 JSON）时没有联网通道。引入 web_fetch，且**同步补 SSRF 防护**（compat-sirius D 面明确「webfetch SSRF 防护」是必补项）。

## 关键决策

### 1. web_search：不引第三方 provider（记档）

**决定（2026-09-13）**：**不引第三方搜索 provider**——后续切到官方模型即可（其服务端自带搜索：如 MiMo 那样在 chat/completions 回 `annotations`，或支持 OpenAI Responses 的 `web_search` 内建工具）。**那时按「模式 2」接**：复用已有 LLM key、**零新增依赖**；形态=搜索只回 URL+片段、读取仍走 `web_fetch`（同一条 SSRF 闸门）、结果在完成契约里标为**非证据**、配了才注册、真机用例进 `test:smoke`。


daluo 无搜索 provider/key。一个没有真实 provider 可验的搜索工具，测试只能对自造 demo 自证，交付的是壳——违背「要真跑」。触发场景 = 用户提供 provider（endpoint + key）时接；届时最小可插拔设计是 `DALUO_WEB_SEARCH_ENDPOINT/API_KEY` + zod 响应映射 `{results:[{title,url,snippet}]}`。

### 2. SSRF 防护（主体工作量，`net/ssrf.ts` 纯函数 + `net/fetch.ts` 传输）

**禁段**（不可漏）：
- IPv4：`0/8,10/8,100.64/10,127/8,169.254/16(含 169.254.169.254),172.16/12,192.0.0/24,192.0.2/24,192.168/16,198.18/15,198.51.100/24,203.0.113/24,224/4,240/4`。
- IPv6：`::,::1,fc00::/7,fe80::/10,ff00::/8` + **内嵌 v4**（`::ffff:0:0/96` v4-mapped、`64:ff9b::/96` NAT64、`2002::/16` 6to4——解出内嵌 v4 再判）。
- 主机名：`localhost`/`*.localhost`/`*.internal`；十进制/八进制 IP（`net.isIP` 先归一化判）；尾点 `localhost.`。

**防 DNS rebinding（TOCTOU）**：不靠「先解析校验再 fetch」。`net/fetch.ts` 把解析并校验后的 IP 直接作为 `hostname` 连接（`servername` 保 SNI、`Host` 头保虚拟主机）——校验与连接同一地址，rebinding 无窗口。不引依赖（node:http/https 原生，fetch 无法 pin 地址）。

**其它护栏**：重定向手动跟随、每跳重新校验、上限 5；响应体 2MB（超限 abort）；超时 30s；Content-Type 白名单（`text/*`、`application/json`、`application/xml`、`application/xhtml+xml`）；HTML → 文本最小化（去 script/style/注释 + 去标签 + 折叠空白 + 5 实体，声明「尽力而为，非解析器」）。

### 3. 工具形态

- `createWebFetchTool(fetchFn?)`——内置进 `daluoTools`（无 key 依赖），fetchFn 可注入替身测试。
- `maxResultSizeChars` 走默认 50k（结果预算管线）。
- 失败 → error result（SSRF 拦截/超时/非 2xx/非文本类型都给清晰 message）。

## 契约影响

无。不动 schema/fold。

## Testing 判据

- `ssrf.test`（纯函数，~11 例）：禁段逐个、IPv6 内嵌 v4（v4-mapped/NAT64/6to4）、主机名黑名单、normalizeHost 尾点、assertFetchableUrl 协议白名单、htmlToText。
- `fetch.test`（真 demo HTTP server + allowPrivateHosts 注入）：抓取 + 手动重定向逐跳校验；默认抓 localhost → SSRF 拦截。
- `web-fetch.test`（fetch 注入 mock）：text/html/json 返回、非文本类型 error、非 200 error、fetch 抛（SSRF）error、空内容。

## Out of Scope

- web_search 的第三方 provider 路线（不引——见决策 1；官方模型自带搜索时按模式 2 接）；robots.txt 尊重；缓存/限速；cookie/session 管理；PDF/二进制解析；JS 渲染页面（headless）。
