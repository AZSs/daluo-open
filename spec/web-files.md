# 工作区文件读 API（M2-3）：右侧文件树的宿主面

> 状态：**proposed（2026-09-16）**。这是 `spec/web-desktop.md` §7「工作区文件与预览」里**归属=宿主**的那一行
> （右侧文件树 → 读文件 API）；预览/灯箱那些**呈现**项另行。上游证据：
> `packages/api/workspace-files/src/index.ts`（`@Remote read/list`，dsh 侧 479 行）。
> 机制**逐字实读过再改写**，不是照着函数名猜的；与本仓既有做法的差异写在决策 3。

## Problem Statement

Web 端要能「看这个工作区里有什么、点开一个文件看内容」。宿主目前**没有任何读文件的端点**：
`/page` `/sessions` `/trajectory` `/sessions/export` 全部只认**会话日志**（唯一由用户输入决定路径的参数是
`session`，走 `resolveSessionFile` 那道路径门）。文件树的前置能力缺这一件，UI 就没得接
（`CLAUDE.md:12`/`spec/roadmap.md:18`：能力块不铺空壳）。

## Solution

### 决策 1：两个只读端点，**路径一律相对于服务的工作区根**（cwd）

| 端点 | 参数 | 返回 |
|---|---|---|
| `GET /files?path=<相对路径，缺省空串=根>` | `path` | `{ path, entries: [{name, type, size?}], truncated }` |
| `GET /file?path=<相对路径>` | `path`, `offset?`, `limit?` | `{ path, text, lines, offset, eof, bytes? }` |

- **`entries` 只带名字与元数据，绝不带回绝对路径**（上游同款纪律：「the wire carries names and metadata
  only」，`directoryEntry()` 里专门剥掉解析后的子目标）。原因：绝对路径会把「服务的工作区根」泄露给页面，
  而它对页面**没有用处**（页面只用相对路径再请求）。
- `type` 为 `file | directory | other`；**软链报它解析后的类型**（上游原话：symlink reports the type of its
  destination，`file` 只是「列出来是这个」而**不是**「内容读得到」——`/file` 自己还会再判一次）。
- `size` 只在**常规文件**且有 stat 时给出（对上上游的 `size?` 可选性）。

### 决策 2：**拒绝与截断分两种口径，不许静默**

这是上游最值得抄的一条判断（原话：*A page above this fails; it is not shortened, because a silently cut page
reads as the whole page*）：

- **一页文本超上限 ⇒ 拒绝**（`413 too-large`），**不截断**——不然「看着像整页」比报错更坏。
- **目录条目超上限 ⇒ 截断但如实报 `truncated: true`**（列表的语义本来就是「一部分」，且截断事实可见）。
- NUL 字节 ⇒ `415 not-text`；**非法 UTF-8 ⇒ 也 `415`**（用 `TextDecoder(fatal: true)`，**不是**静默替换成
  U+FFFD——预览不该把内容改掉还装作读到了）。要**逐字节**真相的场景走原样回吐那条路（`spec/session-export.md`）。
- 上限（模块常量、可被 env 覆盖留给以后，不造半截旋钮）：列表 `MAX_ENTRIES=2000`、一页 `MAX_LINES=5000`、
  一页 `MAX_PAGE_BYTES=2MiB`、单次读块 `256KiB`。
- **读页有界**：按 256KiB 块读、边读边数行与字节，**读到本页末尾就停**（后面不再读）——一个 10GB 的日志
  不会因为「看一眼第 1 行」把内存吃掉，也不会让「一行 100MB」撑爆（字节数在累计时就卡）。

### 决策 3：路径门 —— **与上游刻意不同：我们连 `read` 也 confine 到工作区根**

上游的 `read` **明确允许工作区外的路径**（docstring：*files outside it are allowed*），只有 `list` 走
`confine`（`fs.contains(root, target)` → 否则 `outside-workspace`）。它敢这么做是因为载体是**桌面应用**
（本机用户自己拥有这台机器，agent 才是动作主体，边界交给 sandbox policy）。

**我们不行**：这是一条 **cookie 就能到达的 HTTP 面**（`spec/web-transport.md` §1/§2 整节都在收这条）。
`/file?path=/etc/passwd` 一旦可读，cookie 就成了唯一的一道墙——而本页的纪律恰恰是「不靠单一防线」
（`session` 参数那条路也是这么收的）。故 **`/files` 与 `/file` 都 confine 到 cwd**，五道：

1. **只收相对路径**：绝对路径（含盘符/UNC）直接 400——比「解析后比前缀」少一整类绕过
   （这条是从 `resolveSessionFile` 的 `basename` 那道学的，同一个理由）。
2. **拒 `..` 段与 NUL**（声明式、可枚举，不做「规范化后可能还在里面」的推理）。
3. `join(cwd, rel)` 后过 `isWithinDir`（第二道，防将来放宽成允许子路径）。
4. **解析后判包含**：文件存在则 `realpath` 必须落在 `realpath(cwd)` 之内 ⇒ 工作区里一个指向 `/etc` 的
   软链读不到外面（与 `resolveSessionFile` 自审修过的那条同一个洞、同一道补丁）。
5. **先 lstat 再跟随、跟随后再复核类型**（上游 `inspect`/`locateFile` 的两段式，原话是
   *Gate on the path itself before anything follows it* + stat re-checks what lstat saw）：
   路径本身不存在 → 404；解析后类型变了（file ⇄ dir 掉包）→ 400。列表要求 `directory`、读要求 `file`。

### 决策 4：状态码与 `code` 分离（UI 能按 code 分支，不用猜中文）

`400 bad-request | outside-workspace | not-regular-file | not-directory`、`404 not-found`、
`413 too-large`、`415 not-text`；无 cookie 仍是 `401`（沿用既有信任围栏）。响应 `{ error, code, path }`。

### 决策 5：呈现侧——右侧文件面板**逐层懒展开**，错误与截断都**如实说**

> **2026-09-18 补记（右栏升级为 dock，见 `spec/web-ui.md` 决策 55/56）**：文件树与文本预览
> **不再共用一个面板头，也不再挤在一列里**（树此前给自己留 45% 去陪预览）——它们现在是 dock 的
> **两枚标签**（dsh 也是两个标签类型：`ui-sidebar-files` 与 `ui-sidebar-documentpreview`）：
> 点文件 = 按地址开一枚预览标签（同路径 reveal），树因此占满整页。预览的每页状态（地址 / 读到第几行 /
> 已读文本 / 打开时那份的磁盘版本 / 在飞探针序号）从四个模块级变量搬到了**页的 ctx** 上
> （多枚预览标签各记各的），加载只有一个入口（`openPreview → openFile`）；页内元素一律 class
> （同一段模板会有多份页，id 会撞）。页头的标题与根名 `flex:none;white-space:nowrap`（让位的是搜索框）——
> 不写这两条时 352px 宽的面板里标题会折成两行（活体截图抓到）。

- **逐层懒展开**：点目录才请求它一层（`/files?path=…`），不预取整棵树——工作区可以有 `node_modules`。
- **目录在前只是呈现排序**：API 保证的是**稳定的名字序**，`dirs first` 是调用方的事（上游也是这么划的：
  *Presentation order is the caller's choice*）。判据里钉住了这个分工（API 侧断言的是纯名字序）。
- **错误显示服务端给的 `code`**：UI 不猜措辞——否则「太大（413）」和「不是文本（415）」会显示成同一句话。
  活体验收就用真二进制文件（`.DS_Store`）验过：显示 `…（not-text）`。
- **截断与「还有更多」都要说出来**：目录 `truncated` → 「条目已截断：服务端只回了前 N 个」；
  文本 `eof === false` → 「已到第 N 行，还有更多」+「载入更多行」按钮；`eof === true` → 「（文件末尾）」。
- **不预建任何东西**（空壳红线的同一条）：打开面板只是列目录，不创建、不缓存到磁盘；面板开合偏好存
  `localStorage`（与主题同理，写进用户配置是同一笔后续）。

**如实记的缺口**：`truncated` 这条**只有判据覆盖、没有活体样例**——本工作区没有超过 2000 条的目录
（pnpm 布局把真树放在别处），我不会为了凑一个截图往仓库里塞两千个文件。

### 决策 6：呈现侧——面板过滤框从「过滤已展开层」升级为**全工作区按名搜索**（2026-09-17）

旧实现的过滤框只对已渲染的行做客户端子串过滤——想找深处的文件必须先层层展开。现在：

- **不带斜杠的查询走 `/refs`**（M2-2 那台引擎：BFS 扫盘 + 排除目录表 + 打分排序）——与 @ 引用
  **同一引擎**，不是另造一个搜索端点。实测本仓 7–19ms/次，**不借上游的索引缓存**
  （`file-reference-local` 的 settled index + tool/result 失效重建）：每次真扫、永不陈旧，
  语义零新增；大仓若真慢了，借缓存属另一片（上游整套机制一起借，不借半截）。
- **带斜杠的查询 = 点名看目录**：走 `/files` 单层列出 + 片段过滤（上游 `listDirectory` 的语义），
  不用 `/refs` 递归灌子树——「浏览一个目录」和「模糊搜名」是两件事，各有各的端点。
  点结果里的目录行 = 查询换成该目录前缀（下钻），点文件行 = 开预览（`openFile` 同一条真路）。
- **三条呈现纪律**：①防抖 150ms + **过期应答不画**（`searchSeq` 单调递增，词变了/清空了，
  迟到的旧结果不覆盖新状态）；②截断与零命中**说出来**（「扫描已截断：工作区太大」/「没有命中」）；
  ③搜索容器与树是**兄弟**（`#fsearch` / `#ftree`）——清空还原树时，已展开的层**不被销毁**。
- 旧的客户端 `treeMatch`（只过滤已展开层的那个）随之退场——同一件事不留两套实现。

判据：ui.test 新增 1 条（端点真答「未展开的深文件能搜到」+ 接线 + `searchRowOf` 纯函数 +
下钻路由 + 截断/零命中文案 + placeholder 换口径）；metrics 翻面 1 条（`treeMatch` 纯函数 →
`searchRowOf`）+ 变异翻面 1 条（丢目录段 ⇒ 红）。`npm run check` = 2271 passed。
活体：搜 `needle`（树零展开）命中 `packages/deep/deeper/needle-in-haystack.ts`；搜 `deep` 点目录
`packages/deep` → **单层**只列 `deeper`；再钻一层点文件 → 预览正文正确。截图 `shots/{23,24}`。

### 决策 7：变更条——预览着的文件在磁盘上变了就**出条**，announce 不 apply（2026-09-17）

对齐 dsh `TextPreview` 的 `.changed`（原话：*Announced, not applied: the reader keeps the text
they are looking at*）。我们的**诚实适配**在于触发信号：dsh 靠 instrumented fs 的观察流
（决策已记：我们的真相在会话日志里，文件变动不是事件），所以探针的桥是「**会话里的 tool 事件**
→ 主动再看一眼磁盘」——模型改文件正是这个功能的主场景。

- **`/file` 的每一页带 `version`**（读这份内容时的 mtimeMs）——比对基准。
- **新端点 `/file-version`**（stat-only）：同一道路径门、同一套错误码（404 / 400），不带内容。
- **页面**：tool 事件（`tool-call` / `tool/result`）后防抖 800ms 探一次（一回合成串来，探一次就够）；
  面板没开/没在预览就不探。版本对不上 ⇒ 顶部出条「文件已更新，当前显示为旧内容。」+「重新载入」
  （dsh 文案）；404 ⇒ 「文件不在了（可能被删或改名）…」；探不到 ⇒ **不出条**（probeVerdict 的
  unknown 档——探针失败不该谎报变更）。重载钮走 `openFile` 同一条真路；换预览对象 ⇒ 在飞探针作废。
- **样式逐条对 dsh**：提示条 flex / gap 10 / `6px 10px` / 12px secondary / layer-2 底 / 底缘 0.5px l1；
  重载钮 `4px 10px` / 13px 次要档 / 6px 圆角 / 0.5px l2 描边 / 悬停 layer-3。

判据：files.test 新增 2 条（/file 带 version 且改文件后必变；/file-version 的 200/404/400/401 与
探针不带内容）；ui.test 新增 2 条（probeVerdict 纯函数四档 + 全部接线与 dsh 文案）；metrics 新增
1 条 + 变异 1 条（提示条退回纯文本 ⇒ 红）。`npm run check` = 2277 passed。
活体（真模型真改文件）：预览 `hello/world` → 模型改成 `changed-bar-test` → tool 事件后 800ms 出条
（预览正文未动）→ 点重载 → 正文刷新、条消失。截图 `shots/25`。

### 决策 8：`GET /file/raw`——原始字节读面（模块 10 P1 图片预览 + P2 PDF 预览，2026-11-04）

`/file` 是**文本页**：UTF-8 fatal 解码（图片 415）、每页 2MiB（大图 413）、按行分页（字节被换行语义改动）。
图片/PDF 预览要的是**原始字节**，所以单开一条：不解码、不分页、**超 16MiB 拒绝（413 `payload-too-large`）而不是截断**
（半张图/半个 PDF 比报错更坏）。`files.ts` 的 `readWorkspaceBytes(root, rel, {maxBytes})`：先 `stat` 预判（大文件一字节不读），
再分块读到「上限+1」为止（stat 之后文件继续长大也只会 413，内存有界 ≤ 上限）。

- **content-type 只认「浏览器能安全内联渲染」的扩展名**：图片（png/jpg/jpeg/gif/webp/svg/avif/bmp/ico）**+ PDF**
  （P2 追加），**其余一律 `application/octet-stream`** ——含 `.html`：工作区里的 HTML 被当文档解释就是存储型 XSS 的
  经典入口（不复用 `static.ts` 的 `mimeOf`，那份认 html）。**`.pdf` 能进白名单**是因为它只能被 PDF 查看器解释
  （不是可执行文档），且它必须回 `application/pdf` 才能让浏览器内联预览而不是「下载」。
- 头：`content-type` / `x-content-type-options: nosniff` / `cache-control: no-store` / `content-length`，
  外加 **`content-security-policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`**：`image/svg+xml` 的脚本在
  `<img>` 里不执行，但**直接导航**到这条 URL 会在同源执行（nosniff 不防这个）；沙箱 CSP 让这条永远只是「资源」。
  这条头**图片与 PDF 共用**（PDF 不去 sandbox——实测见下「PDF 内嵌」）。
- 路径门与错误码与 `/file` 同一套（越界 400 / 不存在 404 / 目录 400 / 无 cookie 401），错误体不泄露绝对路径。
- **页面侧**：图片 `<img src="/file/raw?path=…">`、PDF `<iframe src="/file/raw?path=…pdf">`（同源 cookie 自动带）
  ⇒ 页面 CSP 要放行 `img-src 'self'`（P1）与 `frame-src 'self'`（P2）；`webCsp` 一共只放宽三条
  （`style-src`/`img-src`/`frame-src`），其余逐字不动，判据见 `web.test.ts`。

#### PDF 内嵌（模块 10 P2，2026-11-04）

**决策**：PDF **可预览**（Office 仍不内嵌——那要渲染内核，先不定依赖）。服务端只做两件事：
① `rawContentType()` 白名单加 `.pdf` ⇒ `application/pdf`（否则浏览器按 octet-stream 下载，不是预览）；
② 页面 CSP 放行 **`frame-src 'self'` 一条**，客户端用同源 `<iframe src="/file/raw?path=…pdf">` 内嵌浏览器 PDF 查看器。
**不**放宽 `object-src`（`<embed>` 那条路实测也能渲，但要再开一个 CSP 面；iframe 是标准文档嵌入、还能叠加载/错误态，
所以只用 iframe）。

**实测（Chrome 157.0.8103.38，headful + `--headless=new`，真页面 `http://127.0.0.1:5194/?session=…` 注入，CDP）**：

| 场景 | 结果 |
|---|---|
| 改前 CSP（无 `frame-src`），注入 `<iframe>` | `frame-src` 违规、iframe 的 `contentDocument` 为 null（空白） |
| 改后 CSP（`frame-src 'self'`），注入 `<iframe>` | iframe 载入 `application/pdf`：**Chrome PDF 查看器渲染出来**（工具栏 `1 / 1`、页面可见） |
| 改后 CSP，注入 `<embed type="application/pdf">` | 仍被 `object-src` 回落 `default-src 'none'` 拦（证明**只**放宽了 frame-src 一条） |

**关键实测：`/file/raw` 响应上的 `sandbox` CSP 会不会挡掉 PDF 查看器？——Chrome 157 不会，所以 PDF 不去 sandbox。**
带 `content-security-policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` 的 `/file/raw?...pdf`
直连与 iframe 内嵌都照样渲出查看器；CDP `frameTree` 里该 frame 的 `securityOrigin` 仍是
`http://127.0.0.1:5194`（**非不透明 origin**）⇒ Chrome 157 并没有把这条 `sandbox` 施加到「PDF 查看器文档」上，
「sandbox 文档不能加载插件」的老行为在 PDF 查看器上**不复现**。因此：**图片与 PDF 共用同一套头（sandbox 保留）**，
content-type 只由扩展名白名单决定、`nosniff` 仍在、非用户可控 HTML——不存在需要「PDF 例外」的理由。
（若将来换浏览器内核/版本复现该拦截：再做分档——PDF 档去掉 sandbox、图片保留；trigger 就是「PDF 在 iframe 里被
sandbox 拦成空白/下载」这条实测回归。证据目录 `.scratch/pdf-preview-evidence/`（未提交）。）

判据：`files.test.ts` +5（`readWorkspaceBytes` 单元/超限 413 不截断；`/file/raw` 字节与头；content-type 全表；
**PDF 真字节 ⇒ `application/pdf` 且 `.html` 仍是 octet-stream**；边界 400/404/401 + 不泄露绝对路径）+
`/file/raw` 的 sandbox CSP 断言；`web.test.ts` 三条放宽逐一断言 + 锚点 fail-loud + 翻面（塞回旧值/多放宽 object-src
都会红）；`static.test.ts` 自定义 `uiCsp` 基线同样带上 `frame-src 'self'` 且 `connect-src` 额外来源不被挪走。

## Testing Decisions

1. **正路**：根目录列表含已知文件与子目录、`truncated:false`；读一个已知文件头 N 行，`text`/`lines`/`eof` 正确。
2. **越界一批（每条都要真发请求）**：`../../etc/passwd`、`/etc/passwd`、`a/../../b`、含 NUL 的路径、
   **工作区内指向工作区外的软链**（`ln -s /etc/hosts cwd/link`）——全部 400 `outside-workspace`/`bad-request`，
   且**响应体里不得出现**目标文件的内容或绝对路径。
3. **有界**：造一个「一页超 `MAX_PAGE_BYTES`」的文件 → 413（**不是**截断）；造 3000 个条目 → `truncated:true`
   且条目数 == `MAX_ENTRIES`；`limit` 请求超过 `MAX_LINES` → 400（上游同款：asking for more is refused）。
4. **分页不重不漏**：按 `offset` 逐页读完一个多行文件，拼起来等于原文件全文（与 `/page` 的同款判据）。
5. **非文本**：含 NUL 的文件 → 415；非法 UTF-8 字节序列 → 415（两条分别钉住，别合并成一条）。
6. **类型掉包**：对目录发 `/file` → 400 `not-regular-file`；对文件发 `/files` → 400 `not-directory`；
   不存在 → 404。
7. **认证**：无 cookie → 401（两个端点各一条）。
8. **变异**（每条退出码写进提交信息）：①去掉 realpath 那道包含判定 ⇒ 软链越界判据转红；
   ②把「超页拒绝」改成静默截断 ⇒ 413 判据转红；③列表不报 `truncated` ⇒ 截断判据转红；
   ④`limit` 不设上限 ⇒ 超限判据转红。

## Out of Scope（本片不做，附理由）

1. **写文件 / 建目录 / 重命名**：写面要走 policy 与审批通道（`spec/c1-permission-ask.md`），是另一片。
   **只读是**这一片的边界——一个能写的 HTTP 面必须有对应的审批设计，不能顺手开。
2. **文件监听（上游 `changes` 流）**：上游靠 instrumented fs 的观察流，我们的事件真相在会话日志里，
   文件变动**不是**事件（`spec/session-event.md` 三原则①）。要做得先定「文件变更算不算真相」。
3. **二进制/图片/PDF 预览**：图片（P1）与 **PDF（P2，浏览器内置查看器内嵌，见决策 8 的「PDF 内嵌」）已落地**；
   **Office 仍未做**——那要渲染内核（docx/xlsx/pptx 解析），先定依赖与降级文案再说。
4. **目录选择器 / 换工作区根**：`spec/web-desktop.md` §7 另有两行（`directory-picker`、workspace 增删），
   属于 M2-4 与 workspace 写面。
5. **`@` 引用解析**（M2-2）：它要的是**结构化引用 + 越界拒绝**，与本片的读面共用路径门，
   但产物不同（引用 vs 内容），另片做。

## 演进：工具卡「看文件」→ 打开预览并定位行（issue #89，2026-11-24）

**背景（这是回归，不是新需求）**：旧 vanilla Web（`598717c9` 之前的 `page.js` 时代）已有
「工具行『看文件』胶囊 → 打开文件面板 → 有行号就滚到并高亮那一行」（`spec/web-ui-history.md` 有旧实现记录）；
`598717c9`「删除 Web 前端源码，转入 dsh 源码重构」后整块能力丢失，新 Web 只剩「人点文件树」这一条路，
预览也只能从第 1 行起翻。本刀把这条通道按新实现补回。

**注**：本文决策 5/6/7 里出现的 `openFile` / `openPreview` / `page.js` 是**旧 vanilla 实现**的函数名与文件名，
dsh 重写后已不存在——那几段是历史描述；**当前实现见本节**。

**当前实现（React）**：
- 纯函数 `packages/web/src/openFile.ts`：
  - `pathOfInput(input)`：只认结构化字段（`path`/`file_path`/`notebook_path`/`filePath` +
    `line`/`start_line`/`startLine`/`offset`），取不到 → `null`——**不从正文猜路径**
    （`cat /etc/passwd` 那种不算，同旧实现纪律）；
  - `relToRoot(path, root)`：绝对路径 → 工作区相对（`/file?path=` 收相对路径；不在根内原样交给服务端路径门）；
  - `首个加载窗口(line, page)` / `窗口包含行(...)`：首屏从目标行**往前 1/4 页**开，目标行必在窗口内。
- 信号：`Thread` 的工具行在有结构化路径时渲染「看文件」胶囊 → `App.openFileSignal`
  （`{path, line, nonce}`）→ `Dock` 切到「文件」页签 → `FilesTab` 的 `openTarget` 选中文件
  → `Preview` 的 `targetLine` 从目标行附近开页、该行加 `.cl.target`（左缘强调色）并
  `scrollIntoView({block:'center'})`。
- **不抢输入框焦点**：胶囊 `onMouseDown` 阻止默认聚焦（键盘仍可 Tab + Enter）；打开动作本身不 `focus()` 任何输入。
- 顺带修掉预览行号的旧错位：行号 = **当前页起始行 + 页内下标**（此前固定 `index + 1`，从 offset 开页会全错）。

**边界（如实记）**：
- 本轮只做 **Web 端的人点入口 + 行定位**；issue #89 里的「模型主动请求打开」通道（一条轻工具/UI 事件）与
  **TUI 预览面**未做，仍留在 issue #89 的剩余面里。
- 不做编辑器/保存（预览只读，沿既有裁定）；不做图片 OCR / 二进制解析。
- 窄面板（<460）沿用既有「预览占满 + 返回」，不另开一套窄屏交互。

**判据**：`packages/web/test/openFile.test.ts`（5 条：结构化取路径/行号、非法字段、相对化、首窗口、窗口包含行）；
既有 `packages/web/test` 全套（27 文件 / 185 例）+ `npm run check`。
