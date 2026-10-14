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

## 演进（2026-10-14）：响应字符集（`G2-05`）

**缺口**：此前固定 `Buffer.toString('utf8')` —— 一个 GBK / Big5 / Shift_JIS 页面（或 `charset=` 说得很清楚、
但正文不是 UTF-8 的响应）到模型手里就是**一片乱码，而工具什么都不说**。静默 mojibake 比报错更坏：
模型会把乱码当正文继续推理。实现落在 `core/src/net/charset.ts`（解析与解码的**单一来源**），
`net/fetch.ts` 在收 body 时用它，`web-fetch` 工具把说明转进模型可见正文。

三条口径（判据逐条钉住）：

1. **只认声明**：`Content-Type` 的 `charset=` 优先；没有就嗅 HTML 头部的 `<meta charset>` /
   `http-equiv`；再没有就看 BOM（BOM 比声明权威）；都没有 ⇒ UTF-8。**非 HTML 不嗅 meta**（JSON 里碰巧出现
   `<meta charset=...>` 不该改变解码口径 —— 巧合不是声明）。
2. **不认识就如实说**：声明的标签本机解码器不认（ICU 缺该表）⇒ 按 UTF-8 解，**并把说明带进正文**
   （「本机解码器不认识，中文等非 ASCII 内容可能是乱码」）。
3. **不猜**：没有声明、又不是合法 UTF-8 ⇒ **不做**「试 GBK／试 Big5」的猜测（猜错同样是乱码，猜对也说不清依据），
   按 UTF-8 解 + 如实标注。

**边界（如实记）**：解码器表由运行时的 ICU 决定（全 ICU 的 Node 认 `gbk`/`gb18030`/`big5`/`shift_jis`；
裁剪过的构建会不认 —— 那一档走口径 2，出声而不是假装）。`charset=` 写在正文里（HTTP/1.1 之前的老写法）
只有 HTML 的 meta 那一种写法被认。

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

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-09` SSRF 硬约束先于审批缓存（内网/回环直接拒、不触发 ask、不进缓存） | **已在（形态不同）**：SSRF 校验在**取数层**（`net/ssrf.ts` + `net/fetch.ts`）—— 主机名/IP 落禁段（回环/私网/保留/云元数据）**直接抛**，**不经过权限面**（所以既不会触发 ask，也不存在「被缓存跳过」的问题）；且它是**每次**（含重定向**逐跳**）重跑，不是一次性判定。本仓**没有审批缓存**这一层（`G6-21` 未做），所以「SSRF 先于缓存」在形态上天然成立 |
| `G6-12` 域名策略 + CIDR + 默认阻断私网/RFC1918 与云元数据端点 + URL 路径不参与匹配 | **一半已在**：**默认阻断** ✓（`isBlockedIp`：RFC1918 / 回环 / link-local `169.254.*`（含云元数据 `169.254.169.254`）/ 保留段；主机名先 DNS 解析再逐地址判，解析到禁段即拦）；**域名白名单 / CIDR 配置** ✗（本仓没有「出口白名单」这一面）。**触发条件**：真出现「要限制只给出网到某几个域名/网段」的实例（企业场景）⇒ 那时加**白名单**（默认仍是现状的「公开地址可达」），并把「URL 路径不参与匹配」写进判据 |
| `G6-13` WebFetch 预批准域名不进入沙箱网络白名单（GET-only，防 POST 外泄） | **形态不同**：①`web_fetch` **只发 GET**（不带 body、不带 method 参数）✓ —— 「预批准域名不能变成 POST 出口」这半天然成立；②本仓的沙箱**不管网络**（seatbelt/unshare/bwrap 都按「给不给进程出网」这一维，没有按域名的沙箱白名单）⇒ 「预批准域名不进沙箱白名单」这个交叉面不存在。**触发条件**：真给沙箱加「按域名放行」的网络策略时 ⇒ 那时必须把这条交叉口径写死（预批准 ≠ 沙箱白名单） |
| `G6-14` 跨域重定向一律不自动跟随（把是否信任新域交回权限系统） | **形态不同**：本仓**跟随**重定向（上限 `maxRedirects`），但**每一跳都重新做 SSRF 校验**（新的主机名/IP 同样过禁段判定）⇒「跳到内网」被拦。**没做**的是「跨域跳转回权限系统重新审批」（对**公开地址**的跨域跳转我们直接跟）。**触发条件**：真出现「跨域跳转把请求带到不该去的地方」的实例 ⇒ 那时按「跨域跳转需重新审批」加门（数据面已有逐跳校验，加的是治理面） |
| `G6-58` 重定向默认禁止 + 逐规则豁免 | 同 `G6-14`（见 `spec/policy.md` 第 117 批的 `G6-58` 行） |
| `G6-61` Unicode 隐藏字符注入清洗（NFKC + 剥离 Cf/Co/Cn + 已知区间，防 ASCII Smuggling） | **本片新增（真改动）**：`net/sanitize.ts` 的 `stripHiddenChars` —— **NFKC 归一**（兼容字符折叠）+ 剥离 `Cf`（零宽/双向控制/**标签区** `U+E0000–E007F`）/`Co`（私用区）/`Cn`（未分配）+ 两个已知走私区间（变体选择符 `U+FE00–FE0F`、`U+E0100–E01EF`）；`\n`/`\r`/`\t` 属 `Cc` **不动**。**接线**：`web_fetch` 抓回的正文一律过它（HTML 走 `htmlToText` 之后），并且**剥离必须如实报数**（「已剥离 N 个不可见字符：某类/某类 —— 防隐藏指令走私；本结果不是原文逐字节复现」）——静默改字节是本仓最忌讳的失败形态。**判据 +3**（纯函数口径：NFKC 折叠、换行保留、类别判定；工具面：3 个不可见字符被剥 + 报数 + 声明非原文复现；干净内容不刷屏），**变异 3/3 真红**（清洗没接线 / 不剥 `Cf` / 不报数）。**未做（如实记）**：同一条清洗**没有**扩到 `read_file` / MCP 工具输出 / 用户输入那条面 —— 那些是**本地可信来源**（用户自己的文件/自己配的服务器），而注入走私的现实入口是**远端内容**；要扩得先想清「改了字节之后 `模型可见 ⟺ 已记录` 与回读坐标怎么算」 |

