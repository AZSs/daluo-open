# web_fetch：联网抓取 + SSRF 防护（工具对齐批次 2）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode WebFetch / dsh & sirius-base web_fetch。web_search **不引第三方 provider**（无 key 时建了只能自证是壳）；**后续切官方模型**（服务端自带搜索）时按模式 2 接。

## Problem Statement

agent 需要获取网页/接口内容（查文档、看远端 JSON）时没有联网通道。引入 web_fetch，且**同步补 SSRF 防护**（compat-sirius D 面明确「webfetch SSRF 防护」是必补项）。

## 关键决策

### 1. web_search：不引第三方 provider（记档）

**决定（2026-09-13）**：**不引第三方搜索 provider**——后续切到官方模型即可（其服务端自带搜索：如 MiMo 那样在 chat/completions 回 `annotations`，或支持 OpenAI Responses 的 `web_search` 内建工具）。**那时按「模式 2」接**：复用已有 LLM key、**零新增依赖**；形态=搜索只回 URL+片段、读取仍走 `web_fetch`（同一条 SSRF 闸门）、结果在完成契约里标为**非证据**、配了才注册、真机用例进 `test:smoke`。


daluo 无搜索 provider/key。一个没有真实 provider 可验的搜索工具，测试只能对自造 demo 自证，交付的是壳——违背「要真跑」。触发场景 = 用户提供 provider（endpoint + key）时接；届时最小可插拔设计是 `DALUO_WEB_SEARCH_URL/KEY` + zod 响应映射 `{results:[{title,url,snippet}]}`。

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

## 演进（2026-10-14）：响应字符集（`G2-05`）

> 这一节已迁出（2026-11）：正文见 `web-fetch-history.md`（同名小节）。

## Testing 判据

- `ssrf.test`（纯函数，~11 例）：禁段逐个、IPv6 内嵌 v4（v4-mapped/NAT64/6to4）、主机名黑名单、normalizeHost 尾点、assertFetchableUrl 协议白名单、htmlToText。
- `fetch.test`（真 demo HTTP server + allowPrivateHosts 注入）：抓取 + 手动重定向逐跳校验；默认抓 localhost → SSRF 拦截。
- `web-fetch.test`（fetch 注入 mock）：text/html/json 返回、非文本类型 error、非 200 error、fetch 抛（SSRF）error、空内容；
  解码说明**进模型可见正文**、解对了就不带说明（`G2-05`）。
- `charset.test`（纯函数，`G2-05`）：`charset=` 取值（含引号/空值）、meta 两种写法、非 HTML 不嗅；BOM 权威、
  声明的标签不认识 ⇒ 如实标注、未声明又非法 UTF-8 ⇒ 不猜只标注、合法 UTF-8 安静通过。
- `ssrf.test` 增：**真 GBK 响应回环**（`charset=gbk` + GBK 字节 ⇒ 真解出中文；同字节按 utf8 解不是中文的阳性对照）
  与「不认识声明的 charset ⇒ 传输层就带出说明」。

## Out of Scope

- web_search 的第三方 provider 路线（不引——见决策 1；官方模型自带搜索时按模式 2 接）；robots.txt 尊重；缓存/限速；cookie/session 管理；PDF/二进制解析；JS 渲染页面（headless）。

---

# 演进（2026-10-14 第 94 批）：`<pre>` 的空白要保（`G2-03`）

**缺口**：`htmlToText` 把所有 `\s+` 一律折成一个空格 ⇒ `<pre>` 里的**代码示例 / 目录树 / ASCII 图 /
对齐过的表格被压成一行**（缩进全丢）。而「读网页拿到一段代码」正是 `web_fetch` 最常见的用法 ——
模型再照着一行挤在一起的代码改，就是**照着错格式改**。

**落法**：`<pre>…</pre>`（含 `<pre><code>`）**先挖出来**（占位符 `\u0000PRE<n>\u0000`），
里面只去标签 + 解实体、**不折叠空白**；正文照旧折叠；最后把块换回去、前后各留一个换行
（它与正文是两段不同的东西）。`<pre>` 是 HTML 里**唯一**在渲染时真的保留空白的元素 —— 保它是对齐浏览器。

**行内 `<code>` 刻意不一并保**（如实记）：浏览器在行内同样**折叠**空白（`<code>` 的保留语义只在
`<pre>` 里成立），替它保空白反倒是**造出正文里没有的格式**。这一条按真实渲染走，不按「看起来更贴心」走。

**判据**（`packages/core/test/net/html.test.ts` 6 条）：`<pre>` 逐字保留 / `<pre><code>` / 行内 `<code>`
照旧折叠（负控）/ 普通正文零回归（去标签 + 折叠 + 解实体 + script/style/注释）/ 多个 `<pre>` 顺序与分隔 /
块内实体解但空白不动。**变异 4/4 真红**（不挖 pre / 挖了又折叠 / 不换回去 / 正文不折叠）。

---

## 演进：网络出口六条（`G6-09`/`12`/`13`/`14`/`58`/`61`，2026-10-14 第 117 批）

> 这一节已迁出（2026-11）：正文见 `web-fetch-history.md`（同名小节）。


## 演进：`web_search` 落地（`T-01`，2026-11-25）——「模式 2」的可配置端点形态

决策 1 一直记着「web_search 不引第三方 provider，切官方模型自带搜索时按模式 2 接」。**今天先落了模式 2 的
可配置形态**：不新增任何依赖或默认服务，端点由使用者给（`DALUO_WEB_SEARCH_URL`），**没配就不注册这个工具**。

**为什么不是内置某家 provider**：那会凭空多一条外部依赖 + 一套凭证面，而无 key 时它只能自证是壳
（决策 1 的原话）。可配置端点不是壳——它是「你自己的搜索服务」的接入口（内网搜索、公司网关、自建）。

**四条口径**：

1. **没配 ⇒ 工具不存在**（模型看不到），而不是注册一个每次都说「未配置」的空壳。
   端点配成非 http(s) ⇒ **装配当场抛**（配错了就别猜，静默当成「没配」会让排查变成猜谜）。
2. **只回标题 / URL / 片段**，并在回执里明说「**这些片段来自搜索索引，不是证据**——要引用事实就挑 URL 用
   `web_fetch` 取原文再下结论」。正文**一律不在这里抓**：`web_fetch` 才有 SSRF 闸与解码告知，
   在这里再抓一遍就等于把两套安全判断并成一套，迟早漂。
3. **404 记一次，本进程不再探测**（wave #3080 的同款教训）：服务端没这个能力时每轮都白打一次网络，
   日志里看不出为什么慢；记住之后直接回「这个进程不再试」。
4. **失败文本只给状态码**（服务端的散文不可信、也不该进上下文）；网络异常与非 JSON 一律说清
   「是**没搜成**，不是没搜到」——这两种在模型眼里后果相反。

**元数据**：`readOnly: false` + `external: true`（与 `web_fetch` 同档）——网络出站是外部世界副作用，
`read-only` / `workspace` 档下要用户点头。

**加固（第一轮独立审查后补的）**：
- **形状不认识 = 没搜成**：顶层没有 `results` 数组、或条目形状全错 ⇒ 回 error（「形状不认识 / 都不合约定的
  条目形状」），**不许**说成「没有搜到结果」——那会诱导模型去改 query 重试，而该修的是端点契约。
- 标题/片段过 `stripHiddenChars`（去隐藏字符）+ 多空白压一行；标题封顶 160；回执体封顶 2MB（与 `web_fetch` 同口径）。
- **取消信号接上**：`AbortSignal.any([外层 signal, 自家超时])`——只给超时的话，用户按停后还要等满 10s。
- **`http://` + `DALUO_WEB_SEARCH_KEY` ⇒ 构造时抛**（明文发 Bearer 不允许）；没 key 时 http 仍可用（内网自建）。
- 探测缓存**按端点隔离**、只对 404 生效（500 之类是可恢复的，再来一次仍会重试）。
- **URL 也清洗**：带隐藏字符的 URL **整条丢弃并计数**（不静默改写——改过的 URL 已不是索引给的那条）；
  含空白/控制字符或超 2048 字符同样丢。
- **端点 + key 的校验必须在起任何外部资源之前**（`assembly.ts` 的 `输入搜索端点`）：MCP 连接一旦先起来，
  坏配置抛错时调用方拿不到 `ToolAssembly` ⇒ `mcp.close()` 永不执行 = 子进程孤儿（两轮审查各抓到一半）。
- **回执按字节流式读**（`读有界`：边读边数、超 2MB 立刻 `cancel()`）：先 `text()` 再按**字符数**判等于没防
  ——巨型错误页能打爆进程，且 2M 字符的多字节内容≈6MB 字节。

**判据**（`packages/core/test/agent/web-search.test.ts`，**28 条**）：没配不注册 / 配了注册且元数据正确 /
端点配错当场抛 / 真发一次 POST 且带 Bearer / **只调一次端点、不替模型抓结果页** / 兼容 `content` 数组形状 /
**非 http(s) 的 URL 直接丢** / 超上限截断并如实报丢弃数 / 空结果是 success 且文案说清 /
**404 后第二次不再发请求** / 500 只带状态码 / 断网与非 JSON 都说「没搜成」/ 缺 query 不发请求。

**边界（如实记）**：端点按**受信任配置**处理（不复用 `web_fetch` 的私网拦截）——内网搜索服务是正当用法，
而**结果里的 URL 我们不抓**，所以私网拦截该发生在 `web_fetch`，不该在这里重复一遍再把它拦死。
片段是二手信息，可能过期或被改写，所以回执必须带「不是证据」那一句（这是本工具唯一的诚实义务）。

**何时回退到「官方模型自带搜索」**：当模型侧能回 `annotations` / 支持 Responses 的 `web_search` 时，
按决策 1 的原文接——那时不需要用户配端点，但**回执形状与「不是证据」那句话不变**（契约比通道活得久）。

## 演进：`web_fetch` 对抗性测试（2026-11-27，`U-17`）

### 先确认安全面是扎实的（值得记下来，免得以后重查）

`assertFetchableUrl` **只做 URL 形态校验**（只认 http/https；`file:`/`ftp:`/`data:`/`javascript:` 全拒），
**不拦私网 IP** —— 真正的 SSRF 拦截在 `resolvePublicHost`（解析后校验，防 DNS rebinding）。
实测（`resolvePublicHost`）：

| 输入 | 结果 |
|---|---|
| `localhost` / `127.0.0.1` / `::1` / `10.0.0.1` / `169.254.169.254`（元数据） | 拒 |
| `127.0.0.1.nip.io`（**DNS rebinding 经典手法**） | 拒：「解析到私网/保留地址 127.0.0.1」 |
| `example.com` | 放行 |

重定向**逐跳重新校验**（`fetch.ts` 手动跟随）。所以「私网能过」这件事是**误解**：
名字带 ssrf 的那个函数只是解析器，闸在解析之后。

### 挖出的 2 条：最有用的那部分信息被丢掉

**① 非 2xx 只回 `HTTP 404`，正文被丢。**
而**错误正文往往正是最有用的部分** —— API 的 `{"error":"invalid token"}`、站点维护页、限流说明都在里面。
丢掉它，模型只能换 URL 瞎试。**修法**：带上正文，**上限 800 字符**（够看清原因，又不被一页错误 HTML 灌爆上下文）。

**② 服务端不给 `Content-Type` ⇒ 直接当文本。**
第一版 `if (ct && !isTextContentType(ct))` 里那个 `ct &&` 意味着「没声明就放行」——
实测一段 PNG 字节（含 NUL）被原样当「文本」返回给模型。**修法**：没声明时按内容嗅探，
判据与 `read_file` 同款（含 NUL 就当二进制），并给下载出口。

**判据**：`web-fetch.test.ts` 新增 `[AC-33]` 5 条（404 要带正文 · 错误正文有上限 ·
无声明的二进制要判出来 · 无声明的正常文本放行 · **声明了 text/plain 时不做 NUL 嗅探**）。
**变异 3 处实跑变红**：错误正文丢掉 · 正文不截断 · 不做 NUL 嗅探。

**未修（如实记）**：声明了 `text/plain` 却发二进制的服务端仍会被当真文本（那是服务端自报，
不信它就等于不信所有 Content-Type）；响应体上限在 `fetch.ts`，本工具层不重复设。
