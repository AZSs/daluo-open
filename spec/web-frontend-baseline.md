# Web UI 迁移到 React —— 需求基线清单（只读盘点，2026-11-02）

> 这是 `spec/web-frontend.md` 立项的**需求基线**（从盘点工作区移入 `spec/`，让引用在干净 checkout 里也存在）。
> 它是**盘点快照**，不是决策——决策在 `spec/web-frontend.md`。

> **盘点对象**：`packages/server/src/ui/html.ts`（268 行）+ `page.js`（7661 行）+ `page.css`（1828 行），
> 以及它们背后的服务端契约（`server.ts` 端点表）与判据（`packages/server/test/`）。
>
> **快照与行号可信度**（务必先读）：`page.js` 最后修改 2026-10-26、`page.css` 2026-10-14，本次盘点期间
> **未变**，其行号可直接采信。`server.ts` / `html.ts` / `static.ts` 在盘点期间正被**并发的另一个写者**修改
> （`git status` 里是 `M`；`html.ts` 在几小时内从 260 → 268 → **277** 行，新增了页面侧插件脚本注入）。
> `html.ts` 的**页面正文行号**已按 277 行版逐条复核（正文没动，只有头部/签名区与 `<style>`/`<main>` 上移）；
> `server.ts` 的行号只作定位提示（`端点定义` 表当前在 `server.ts:1176-4207`，`内建UI路径` 在
> `server.ts:4215`），**路径名是稳定的，行号会漂**。结论句后面的 `文件:行号` 就是证据；给不出的写「未核实」。

## 0. 一句话结论

这不是「一个页面」，而是**一个单文件 SPA**：1 个 IIFE（7661 行、约 360 个函数声明、41 个被标注成
「纯函数区段」的段落——判据按标记切出源码去断言/求值）+ 60 处 `fetch(` / `EventSource` 接线
（**60 个「方法+路径」组合 / 54 个唯一路径**）+ 一套从 dsh 逐字移植的 token 层
（586 个 CSS 变量）+ **65 条 `ui.test.ts` 判据 + 14 个其它 UI 判据文件**。React 重建的真实成本不在
「画界面」，在**保住这些判据钉住的行为**与**那份 CSS/token 层**。

---

## 1. 页面区域结构

骨架（`html.ts`）是 `<main>` 三列：`aside`（侧栏）+ `section#conv`（会话）+ `aside.rightdock`（右栏，可收起），
加 5 个浮层。逐区如下：

| # | 区域 | 证据 | 职责 |
|---|---|---|---|
| 1 | `<main>` 三列容器 | `html.ts:37-129` | 布局根；侧栏 + 会话列 + 右栏；右栏 hidden 时不占位 |
| 2 | 侧栏 logo 行（品牌 + 收起钮） | `html.ts:43` | 品牌 SVG（`brandMarkSvg(20)`，来自 `brand.ts`）+ `#collapse`（收起成 56px rail） |
| 3 | **顶部动作列** `#navList` | `html.ts:47-50` | 三行：新建会话（`Ctrl+N`）/ 搜索会话（`Ctrl+K`）/ 插件。**只摆真有的动作**，每行 = 字形 + 标签 + 右贴快捷键提示（`spec/web-ui.md` 决策 63） |
| 4 | 视图页签 `#viewtabs` | `html.ts:55` | 「项目 / 会话」两档真视图（同一份 `/sessions?grouped=1` 数据，`page.js:1499-1519`） |
| 5 | 段头 `#sessions-head` | `html.ts:56` | 标签（项目/会话）+ 搜索槽（`#ws-search` + `#filter`）+ 动作簇（`#show-archived` 归档开关、`#ws-add` 加工作区）。搜索默认**收起**，展开时标签与动作收成 0 宽（`page.js:7539-7547`） |
| 6 | 工作区菜单 `#wsmenu` | `html.ts:57` | 点当前项目行弹出：列工作区、切换根、移除登记、浏览目录（`page.js:1427-1474`） |
| 7 | 当前项目行 `#wsgroup` | `html.ts:58` | caret + 文件夹字形 + 名字 + 计数；`title` = cwd（切根与「记住会话」的根判定都读它） |
| 8 | 会话列表 `#sessions` | `html.ts:59` | 分组树或平铺表，整块由 JS 重画（`page.js:1580-1649`） |
| 9 | 底部任务段 `#taskarea` | `html.ts:63` | 常驻一段：任务计数 + 行（命令 + 状态·时长）；空态写「还没有任务」（`page.js:5596-5608`） |
| 10 | 底部设置入口 | `html.ts:64` | `#settings` 打开设置模态框 |
| 11 | 会话头 `#sesshead` | `html.ts:70-92` | 两行：标题行（标题 + 导出/分支/任务/计划模式/在文件管理器显示/用其他应用打开/⋯/右栏）+ 页签行（对话/轨迹）。**没选会话时整块 hidden**（空态由 hero 承担） |
| 12 | 对话流 `#stream` + `#rail` + `#tobottom` | `html.ts:94-97` | 事件流的 DOM 容器；回合导航条（一格一轮，`page.js:3056-3089`）；「回到最新 ↓」浮标 |
| 13 | 审批条 `#ask` | `html.ts:99` | 常驻 DOM，靠 class `on` / `on stale` 表示有效/失效（`page.js:1891`、`1901`）；含来源徽章、风险徽章、问题文本、文本输入（提问档）、选项按钮、允许/拒绝 |
| 14 | 已授予「总是允许」`#ask-grants` | `html.ts:103` | 本会话授权账本，可撤销；无授予时整块 hidden（`page.js:2014-2059`） |
| 15 | 任务面板 dock `#tododock` | `html.ts:106` | `todo/update` 最新整表，composer 上方的卡；空清单不画（`page.js:2999-3033`） |
| 16 | 待发队列面板 `#queue-panel` | `html.ts:107` | 排队/插话两档的待发项，可切档/编辑/删除（`page.js:4933-4994`） |
| 17 | composer `form#composer` | `html.ts:108` | `@`引用层 + 斜杠命令层 + textarea + 文件选择 + 工具簇（权限档芯片、附件、插话、停止）+ 尾部（上下文芯片、模型座位、发送） |
| 18 | 会话统计 `#stats` | `html.ts:110` | 轮/步/tokens/缓存命中；空会话不画（`page.js:2960-2977`） |
| 19 | 右栏拖拽条 `#fresize` | `html.ts:112` | 拖宽（只记这台浏览器）；键盘 ←/→ 每次 32px（`page.js:7458-7505`） |
| 20 | 右栏 dock `#rightdock` | `html.ts:116-128` | 标签条（`#dockstrip`）+ 三个控制钮（＋/全屏/收起）+ 页容器 `#dockpages` |
| 21 | dock 页模板 ×6 | `html.ts:131-169` | `tpl-files` / `tpl-preview` / `tpl-git` / `tpl-diff` / `tpl-terminal` / `tpl-guide`；**页内一律 class 不挂 id**（同一段模板会同时长在多个标签里） |
| 22 | 设置模态框 `#settings-panel` | `html.ts:171-265` | 遮罩 + 800×800 面板 + 左 188px 导航（通用/模型/插件）+ 面板内回执 `#setnote` |
| 23 | 目录选择模态框 `#picker` | `html.ts:266-273` | 只列目录，选中即登记 + 切根（`page.js:3500-3570`） |
| 24 | 空态 hero | `page.js:5100-5114` | 品牌 + 一句话 + 工作区芯片；`#conv[data-hero]` 让 composer 与 hero 一起垂直居中 |
| 25 | 回执条（无独立 DOM） | `page.js:306-329` | `note()`：设置面板开着 → 写 `#setnote`（6s 自动消失）；否则往 `#stream` 追加一条 `.note`。**这是全页唯一的「错误条/成功条」** |
| 26 | 动态创建的节点 | `page.js:4550-4575`（`#sysprompt`）、`page.js:1713-1721`（行菜单 `.sessmenu`）、`page.js:4618-4631`（头菜单）、`page.js:3608-3664`（模型菜单）、`page.js:4692-4706`（权限档菜单） | 骨架里**没有**这些节点，靠 JS 建：迁移时容易整块漏掉 |

**互斥/显隐规则（必须一并搬走）**：
- 右栏收起 → `#rightdock.hidden`；`#fresize` 与全屏钮的显隐由 `applyDockLayout()` **一处**决定（`page.js:5440-5467`）。
- 空态 ↔ 会话态：`#sesshead.hidden`、`#conv[data-hero]`、`#prompt.placeholder`、发送键语义**四件一起变**
  （`page.js:1806-1809`、`5100-5130`、`4399-4419`）。
- 模态互斥：打开设置 / picker / 模型菜单 / 头菜单 / 权限菜单 / 工作区菜单 / dock ＋菜单 之前先关别的
  （`page.js:4341`、`page.js:3428`、`page.js:2111`）；文档级「点外面收起」四条各自挂在 document 上：
  模型菜单 `page.js:3714`、工作区菜单 `page.js:3783`、设置面板 `page.js:4358`、dock/任务菜单 `page.js:7511`。

---

## 2. 视图 / 页签 / 面板

### 2.1 三层页签，互不共享状态

| 层 | 档位 | 证据 | 入口 | 互斥关系 |
|---|---|---|---|---|
| **侧栏视图** | `projects`（按工作区分组的树，缺省）/ `sessions`（跨工作区平铺表） | `html.ts:55`；`page.js:1495-1519`、`1529-1541`、`1545-1576` | 点页签；选择写 `localStorage['daluo.view']` | 同一份 `/sessions` 数据；平铺档隐藏「当前项目」行但**保留**段头三动作（`page.js:1504-1507`） |
| **会话视图** | `events`（对话）/ `trajectory`（轨迹） | `html.ts:89-91`；`page.js:1231-1245`、`952-1230` | 会话头页签 | 二选一；切回对话 = **重新 `subscribe()` 重放**；`#stream` 加/去 `.traj-mode` |
| **设置页签** | `general`（通用设置）/ `models`（模型）/ `plugins`（插件） | `html.ts:177-179`、`190`、`222`、`257`；`page.js:3798-3808` | 底部「设置」、`⌘`?否、顶部动作列「插件」（直接落 plugins 页）、模型菜单「管理模型」（落 models 页） | 一次只显示一页；打开时**现问** `/plugin-ui` 与 `/models`（`page.js:4340-4350`），不吃缓存 |

### 2.2 右栏 dock（6 种页类型）

注册表 `DOCK_KINDS`（`page.js:5263-5270`）：

| kind | 标题 | 认地址吗 | 造页函数 | 说明 |
|---|---|---|---|---|
| `files` | 工作区文件 | 否（一栏一份） | `makeFilesPage`（`page.js:5511`） | 逐层懒展开 + 全量按名搜索 |
| `preview` | 文本预览 | **是**（路径即地址） | `makePreviewPage`（`page.js:5531`） | 同路径**聚焦已有标签**，不开第二份（reveal 语义） |
| `terminal` | 终端 | 否 | `makeTerminalPage`（`page.js:6347`） | 一枚标签一个 shell；关标签 = `POST /terminal/close` |
| `git` | 变更 | 否 | `makeGitPage`（`page.js:5688`） | 分支/上游/领先落后 + 变更清单 |
| `diff` | 改动 | 是（文件路径） | `makeDiffPage`（`page.js:5750`） | 单文件 unified diff |
| `guide` | 开始 | 否 | `makeGuidePage`（`page.js:6573`） | 兜底页：罗盘 + 每个类型一枚入口胶囊；**单独留着时不可关** |

标签表规则（纯函数区段 `dock-core`，`page.js:5148-5211`）：类型去重、按地址 reveal、引导页不可关、
关掉最后一枚 = 收起整栏；关当前标签焦点落**右邻**（`page.js:5194-5201`）；键盘 ←/→ 环绕、Delete 关闭
（`page.js:5327-5336`）；空栏展开时种兜底页（`page.js:5401-5412`）。

**每标签一份页状态**：滚动位置、已展开的树、搜索词、预览的地址/已读文本/版本、终端的 shell 与历史，
全部挂在 `dockPages[id]` 上（`page.js:5286-5297`）——**切标签不重画**，这是 dsh 的语义，也是 React 重建最容易做丢的一条。

---

## 3. 交互清单

### 3.1 会话与侧栏

| 交互 | 证据 | 要点 |
|---|---|---|
| 新建会话 | `page.js:5116-5130`；入口 `html.ts:48` | **不预建空文件**：只清当前选中 + 复位视图 + 回 hero，下一条消息才建会话 |
| 选会话 / 续跑 | `page.js:1786-1840`、`3424-3478` | 已有会话里说话 = **续跑它**（不是另开）；只有 `current === null` 才新建文件名 `s-<ts>.jsonl` |
| 标题搜索（本地即时） | `page.js:1609-1618`、`1548-1551`、`1251-1253` | 名字 + 标题 子串、大小写不敏感；平铺/分组两档都做 |
| 正文搜索（服务端） | `page.js:1251-1265`、`1273-1289` | `GET /search?q=`，250ms 去抖；命中可点 → `subscribe(file, seq)` **跳到那一条**并 `flash` 高亮（`page.js:292-305`）；`skipped` 要如实说 |
| 归档开关 | `page.js:7554-7563` | `aria-pressed` + `aria-label` 同步（判据钉住这一对）；归档=从列表收起，文件不动 |
| 拖拽排序 | `page.js:1309-1331`、`1354-1426` | **只有活动组能拖**；`POST /sessions/order`；服务端为准，失败如实说并重列 |
| 工作区切换 | `page.js:1427-1484` | 点别的根 = 先 `POST /workspace` **再整页 reload**；移除登记走 `/workspaces/unregister` |
| 死工作区收拢 | `page.js:1623-1638` | 「另有 N 个工作区目录不在了」可展开；展开态**只存内存** |
| 行菜单 | `page.js:1713-1721`、`1675-1711` | 重命名 / 分支 / 归档 / 删除（**两步确认**） |
| 行内改名 | `page.js:1724-1742`、`4642-4670` | 侧栏行内与标题行内两处；Enter 提交 / Esc 取消 / 失焦各自语义 |
| fork / 分支 | `page.js:1694-1709`（复制整条）、`2619-2648`（从某条 seq 分叉） | `POST /sessions/anchors` 取锚点 → `POST /sessions/fork`（带 `at`）；建成即切过去 |
| 恢复上次会话 | `page.js:7630-7660` | `localStorage['daluo.session'] = {root,name}`；根要对上、列表里真有，否则安静清掉 |
| 导出 | `page.js:1802-1805` | `<a id="export" download href="/sessions/export?session=">`；**未选会话时不带 href 也不显示** |

### 3.2 对话流 / 消息

| 交互 | 证据 | 要点 |
|---|---|---|
| 事件重放 + 增量 | `page.js:1813-1839` | `new EventSource('/events?session=')`；`seen` 按 seq 去重；`rawBySeq` 存原文；`note` 是**具名事件**（`addEventListener('note')`） |
| 用户消息气泡 | `page.js:3121-3138` | 乐观节点**就地认领**（`replaceWith`），内容不一致才摘掉 |
| 助手消息 | `page.js:3140-3194` | **先想后答**：reasoning 先画（两趟遍历），再正文/工具卡；正文不装气泡（文档式） |
| Markdown 子集 | `page.js:331-536`（`md-core`）、`676-728` | 标题/列表/引用/分隔线/围栏代码/GFM 表格/行内码/粗斜体/链接（只认 http(s)） |
| 工具卡 | `page.js:758-813`、`3196-3217` | 一行摘要 + 可展开体；失败**默认展开**且标 `data-state=err`；`present.title` 优先 |
| 命令实时输出 | `page.js:2182-2218` | 卡上实时区只留尾部 4000 字符；「停这一条」→ `POST /command/stop` |
| 回合折叠 | `page.js:2793-2856`（`sealTurn`）、`2737-2778`（纯函数） | 最少两个工具调用才折；失败不折；跳转命中不折；设置里「折成一行 / 全摊开」 |
| 回合导航条 | `page.js:3047-3091` | 一格一轮（**真实**用户消息才计数）；滚动位置全从 DOM 量 |
| 统计行 | `page.js:2920-2977` | 轮/步/tokens/缓存命中；数据全来自已收到的事件 + `/tokens` 兜底 |
| 消息动作行 | `page.js:2567-2618` | 复制 / 好评 / 差评 / **从这条分支**；上一回合的动作行降级为 hover 才显 |
| 复制 | `page.js:2338-2382` | 只拿正文（不含工具参数/时间戳） |
| 思维链块 | `page.js:2383-2438`、`2119-2152` | 历史里的默认收起；流式时单独一块，标「思考中…」 |
| 系统注入行 | `page.js:3108-3113`、`2732-2735` | 不当成人的气泡；独立 `.sysline` + 「系统注入」标签 |
| system prompt 开关 | `page.js:4550-4575` | 内容来自 `prompt/system` 事件（不重算）；**动态建** `#sysprompt` |
| 反馈（好评/差评） | `page.js:2521-2554`、`2543` | `GET/POST /feedback`；只落在按钮上，**不画对话行** |

### 3.3 composer / 发送

| 交互 | 证据 | 要点 |
|---|---|---|
| 发送 | `page.js:3424-3478` | 行首 `/命令` → 不走模型；运行中 → 进队列（`/chat` 会 409）；发送前 `subscribe` + `openLive` + `setRunning(true)` |
| 运行中发送语义 | `page.js:4903-4907`（`busyActions`）、`4399-4418` | 主键变「排队/插话」，副键给**另一档**；空输入才禁用（**不许**用 running 禁用） |
| 停止 | `page.js:3485-3491` | `POST /interrupt`；失败如实说（409=其实没在跑）；队列不丢 |
| 插话 | `page.js:5021`、`5012-5018` | `POST /queue {op:'add', placement:'steering'}` |
| 待发队列面板 | `page.js:4921-5009` | 只有一份真相（`GET /queue` 投影），**不维护影子状态**；可切档/编辑/删除/折叠 |
| `@` 文件引用 | `page.js:4430-4507`、`538-560`（纯函数） | 行首或空白后触发；120ms 去抖；Enter=选中、↑↓ 移动、Esc 收起；目录留开引号 |
| 斜杠命令 | `page.js:4502-4544`、`4767-4815` | 候选来自 `GET /commands`；发送时不发给模型，走 `POST /command` |
| 附件上传 | `page.js:3405-3422`、`3392-3403` | 按钮 + 拖放 + `#file-input`；空文件/超 1MB 走 `note` 给另一条路；成功插成 `@` 提及 |
| 模型选择（自绘两级菜单） | `page.js:3552-3755` | 根 pane（模型 / 管理模型）→ 模型 pane（搜索 + 分组 + ✓ + 失败告警）；**一次点击把 {provider, model} 两半一起交** |
| 权限档芯片 | `page.js:4672-4742` | 取值链「会话事件 ?? 启动缺省」；用户**双向**切，`POST /session-profile`，下一次请求生效 |
| 上下文芯片 | `page.js:2920-2955` | 分子来自事件 usage，窗口来自 `GET /provider`；估算加 `~`；取不到不画 |
| 计划模式芯片 | `page.js:3318-3342` | 只认日志最后一条 `plan/mode`；纯指示，网页里不能切 |
| 任务按钮 + 菜单 | `page.js:5549-5637` | `GET /tasks`；轮询**只在有人看时**转（菜单开着 or 有 running） |
| 输入法保护 | `page.js:5023-5077`（`ime-core`） | `isComposing` / `keyCode 229` / `compositionend` 后 10ms 三道门 |
| 输入框自增高度 | `page.js:4830-4833` | 上限 336px |

### 3.4 右栏 / 终端 / 文件

| 交互 | 证据 | 要点 |
|---|---|---|
| 开/关右栏 | `page.js:5413-5425`、`7506-7509` | `#files` 钮 / `#dock-collapse`；状态记 `daluo.dock` |
| 全屏档位 | `page.js:5430-5467` | `dockFull` 或**窗口装不下两列**时自动 full；宽度写 `--dock-w: calc(var(--ui-vw) - var(--rail-w))`；装不下两个时全屏钮收起 |
| 拖宽 | `page.js:7455-7505` | pointer 拖 + 键盘 ←/→ 32px；`dockPresentation`/`clampDockWidth` 纯函数（`page.js:2857-2879`）；只记这台浏览器 |
| ＋ 菜单 | `page.js:5468-5500` | 只列 `page:true` 的类型；已开则聚焦不重开 |
| 文件树 | `page.js:7184-7253` | 逐层懒展开、目录在前、错误显示服务端 `code`、截断如实说 |
| 文件按名搜索 | `page.js:6974-7090` | 打字走 `GET /refs` 搜**整个工作区**；点目录下钻、点文件开预览 |
| 预览 | `page.js:7320-7386` | 分页读 `/file?offset=`；逐行 span（可高亮目标行）；「载入更多行」；`eof` 如实说 |
| 变更条 | `page.js:7388-7448` | 探针 `/file-version` 比对打开时版本；`same/changed/gone/unknown` 四档；**只 announce 不 apply** |
| 变更订阅 | `page.js:2229-2281` | `new EventSource('/watch?session=')`；`ready`/`gap`/`change` 三类帧；`gap` ⇒ 整块重取；去抖 600ms |
| git 变更页 | `page.js:5688-5750` | `GET /git`；非仓库如实说；截断要说；点一行开 diff 页 |
| diff 页 | `page.js:5750-5790`、`5662-5682` | `GET /git/diff?path=`；逐行按 `diffLineRole` 上色 |
| 分支芯片 | `page.js:5792-5804` | 只在是 git 仓库时出现；点它开变更页 |
| 终端（管道档） | `page.js:6347-6460` | 整行 `POST /terminal/send`；页面自己画敲的那一行；↑↓ 本页历史 |
| 终端（PTY 档） | `page.js:6384-6431` | **按键转发**（`keyBytes` 纯函数区段 `page.js:6233-6324`）；回显由 PTY 给；鼠标上报；`/terminal/screen` 轮询整屏重绘 |
| 终端生命周期 | `page.js:6519-6570`、`6432-6437` | `POST /terminal` 开、`/terminal/events?id=` 跟、关标签即 `/terminal/close`；`chunk`/`snapshot`/`status` 三类帧 |
| 引导页 | `page.js:6573-6597` | 罗盘 + 每类型一枚胶囊；≤4 条时带描述（`guideShowsDesc`，`page.js:5210`） |

### 3.5 全部快捷键（逐条）

| 键 | 作用 | 位置 |
|---|---|---|
| `Ctrl/Cmd+N` | 新建会话（全局） | `page.js:7606-7615`（`k === 'n'` 在 7612） |
| `Ctrl/Cmd+K` | 展开并聚焦会话搜索（全局） | `page.js:7606-7615`（`k === 'k'` 在 7613） |
| 上面两个的**门** | 仅当焦点不在 input/textarea/select/contenteditable、未被 preventDefault、设置面板关着 | `page.js:7607-7611` |
| `Esc` | 关行菜单 | `page.js:1660` |
| `Esc` | 清空搜索框并收起搜索 | `page.js:7545-7552` |
| `Esc` | 关 picker | `page.js:3789` |
| `Esc` | 关设置面板 | `page.js:4370` |
| `Esc` | 关模型菜单并回焦到座位 | `page.js:3683` |
| `Esc` | 关 `@` 引用层 / 斜杠命令层 | `page.js:5069-5072` |
| `Esc` | 退出队列行内编辑 | `page.js:4992` |
| `Esc` | 取消改名（侧栏行 / 标题行） | `page.js:1739`、`4667` |
| `↑` / `↓` | 模型菜单项移动 | `page.js:3684`、`3675-3688` |
| `←` | 模型菜单从模型 pane 回根 pane | `page.js:3685-3687` |
| `↑` / `↓` | `@` 引用候选 / 斜杠命令候选移动 | `page.js:5053-5054`、`5059-5068` |
| `Tab` / `Enter` | 选中候选（引用 / 命令） | `page.js:5056`、`5063-5070` |
| `Enter` / `Space` | 激活折叠工具卡头 | `page.js:809` |
| `Enter` / `Space` | 打开工作区菜单（`#wsgroup`） | `page.js:3778` |
| `Enter` / `Space` | 焦点 dock 标签 | `page.js:5328` |
| `→` / `←` | dock 标签焦点环绕 | `page.js:5329-5333` |
| `Delete` / `Backspace` | 关闭当前获焦 dock 标签 | `page.js:5334` |
| `←` / `→` | 右栏宽度 ∓32px（键盘可访问性） | `page.js:7487-7496` |
| `Enter` | 提交提问档的答案（`Shift+Enter` 换行） | `page.js:7622-7624` |
| `Enter` | 队列行内编辑提交 | `page.js:4990-4992` |
| 终端键位全表 | 方向键/Home/End/PgUp/PgDn/F1-12/Ctrl-字母/Alt-字母/粘贴 | `keyBytes` `page.js:6240-6305`、`cursorKeyBytes` `6268-6273`、`pasteBytes` `6274-6282`、`mouseReport` `6283-6306` |

**合计：全局 2 个 + 组件级 14 组（含终端键位表一整套）。**

---

## 4. 服务端契约

### 4.1 端点总账

- 服务端 `端点定义` 表：**69 条路由 / 65 个唯一路径**（`server.ts:1176-4207`；其中 `/queue`、`/settings`、
  `/workspace`、`/plugin-ui` 四条各注册了 GET+POST 两种方法）。`内建UI路径` = `/`、`/ui.js`（`server.ts:4215`）。
- 页面实际接：**60 个「方法+路径」组合 / 54 个唯一路径**（GET 27 + POST 29 + SSE 4；
  其中 `/settings`、`/plugin-ui`、`/workspace`、`/provider`、`/queue`、`/feedback` 六个路径 GET+POST 都用了）。
- 另有两条**不由 `fetch` 发起**的页面自身路由：`GET /`（导航）与 `GET /ui.js`（`<script src>`）。
  ⇒ 54 + 2（页面自身）+ 9（未用）= 65 唯一路径 ✓。
- 页面**没接**的 9 条：`/health`、`/auth`、`/page`、`/runs`、`/runs/:id`、`/runs/:id/cancel`、`/terminals`、
  `/terminal/read`、`/sessions/labels`（这些是 CLI/API 面，不是 UI 面；React 版**不需要**补）。
- 交叉闸：`scripts/check-web-endpoints.ts` 扫 `page.js` 的 `fetch` 字面量，与 `端点定义` 三向比对
  （P1 调了不存在的端点 / P2 动态调用如实计数 / P3 扫描面下限 20，见该文件 1-40 行）。

### 4.2 HTTP 端点（按用途分组；行号 = `page.js` 调用点）

**会话与列表**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| GET | `/sessions?grouped=1[&archived=1][&revision=]` | `1592` | 分组/平铺列表（含 `unchanged` 增量） |
| POST | `/sessions/order` | `1324` | 拖拽排序 |
| POST | `/sessions/rename` | `1735`、`4655` | 改名（侧栏 / 标题） |
| POST | `/sessions/archive` | `1681` | 归档 / 取回 |
| POST | `/sessions/delete` | `1692` | 删除（不可逆） |
| GET | `/sessions/anchors?session=` | `2623` | fork 锚点 |
| POST | `/sessions/fork` | `1699`、`2630` | 复制整条 / 从某 seq 分叉 |
| GET | `/sessions/export?session=` | `1804`（href） | 导出（浏览器下载） |
| GET | `/running?session=` | `1847`、`1895` | 此刻在不在跑（订 `/live`、审批条有效性） |
| GET | `/tokens?session=` | `2939` | 上下文用量估算兜底 |

**对话与输入**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| POST | `/chat` | `3464` | 发一轮（body: prompt/logFile/sessionId/stream） |
| POST | `/interrupt` | `3487` | 中断这一轮 |
| GET/POST | `/queue?session=` / `/queue` | `4926` / `5000` | 待发队列读；op = add/steer/edit/remove |
| POST | `/command` | `4816` | 走宿主斜杠命令 |
| POST | `/command/stop` | `2207` | 只停这一条命令 |
| GET | `/commands` | `4788` | 命令候选 |
| POST | `/upload?name=` | `3411` | 附件（body = 原始字节） |
| GET | `/refs?query=` | `4487`、`7004` | 工作区按名搜索（@ 引用 / 文件搜索共用） |
| GET | `/search?q=` | `1254` | 会话正文检索 |
| GET | `/models[?session=]` | `3723`、`4311` | 模型目录（按提供方分组） |
| POST | `/session-model` | `3737` | 会话内切模型（{provider, model}） |
| POST | `/session-profile` | `4727` | 会话内切权限档 |
| GET | `/provider` | `2944`、`4183`、`4738` | 提供方 + 上下文窗口 + 启动 profile |
| POST | `/provider` | `4202` | 提供方整表替换（草稿保存） |
| POST | `/provider/test` | `4255` | 测连通（真打一次清单 + 最小补全） |
| GET | `/trajectory?session=` | `1241` | 轨迹投影（服务端重算、可丢弃） |
| GET | `/feedback?session=` | `2530` | 已有批阅结论 |
| POST | `/feedback` | `2543` | 记/撤反馈 |
| GET | `/grants?session=` | `2017` | 本会话授权账本 |
| POST | `/grants/revoke` | `2046` | 撤销授权 |
| POST | `/answer` | `2004`、`2075` | 审批/提问应答（结构化 answer / 自由文本） |

**工作区与文件**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| GET | `/workspace` | `3758` | 当前根 |
| POST | `/workspace` | `1477`、`3538` | 切根 / 选目录（切完 reload） |
| GET | `/workspaces` | `1430` | 工作区清单 |
| POST | `/workspaces/unregister` | `1448` | 移除登记（不动文件） |
| GET | `/fs-dirs?path=` | `3524` | 目录浏览（picker） |
| GET | `/files?path=` | `7039`、`7189` | 目录一层 |
| GET | `/file?path=&offset=` | `7352` | 分页读文本 |
| GET | `/file-version?path=` | `7441` | 变更探针 |
| GET | `/git` | `5706`、`5794` | 分支/上游/变更清单 |
| GET | `/git/diff?path=` | `5755` | 单文件 diff |

**设置与宿主**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| GET | `/settings` | `141`、`4738` | ui.* 偏好 + profile + 配置文件路径 |
| POST | `/settings` | `158`、`4300` | 写偏好（白名单 6 键 + models.default） |
| GET | `/plugin-ui` | `215` | 插件贡献的设置行 |
| POST | `/plugin-ui` | `222` | 改插件设置行 |
| GET | `/apps` | `4584` | 「用其他应用打开」清单 |
| POST | `/open-external` | `4577` | 在文件管理器显示 / 用某应用打开 |

**任务**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| GET | `/tasks` | `5550` | 后台任务清单 |
| POST | `/task-stop` | `5577` | 停止一个任务 |

**终端**
| 方法 | 路径 | 调用点 | 用途 |
|---|---|---|---|
| POST | `/terminal` | `6527` | 开 shell（返回 id/pid/pty） |
| POST | `/terminal/send` | `5815`、`6374`、`6417`、`6430` | 整行 / 原始字节 |
| POST | `/terminal/resize` | `5936` | 改 cols/rows |
| POST | `/terminal/signal` | `6359` | SIGINT |
| POST | `/terminal/close` | `6436`、`6512` | 关 shell |
| GET | `/terminal/screen?id=` | `5829` | 整屏快照（轮询） |

**页面自身**
| 方法 | 路径 | 证据 | 用途 |
|---|---|---|---|
| GET | `/` | `server.ts:1474` 起（`uiHtml(...)`） | 页面骨架 + CSP + `no-store` |
| GET | `/ui.js` | `server.ts:3047` 起 | `UI_JS` 原样 + `default-src 'none'` + `no-store` |

### 4.3 SSE / 流式（4 条，全部同源）

| 端点 | 调用点 | 帧/事件形状 | 重连与中断处理 |
|---|---|---|---|
| `GET /events?session=` | `page.js:1813` | **会话事件流**：每条 `data:` 是 `SessionEvent` JSON（`type`/`seq`/`ts`/…）；另有**具名事件** `note`（`page.js:1835`） | 浏览器 `EventSource` 自动重连并带 `Last-Event-ID`，只补事件；**「此刻的队列/运行态」另走 `onopen` 一次拉回**（`loadQueue()` + `探运行态`，`page.js:1815-1819`，`spec/b3-server.md`） |
| `GET /live?session=` | `page.js:2112` | 临时增量帧：`{delta}`（正文）/`{reasoning}`（思维链，不落日志）/`{done,dropped}`/`{命令:{kind:'命令起'\|'命令输出'\|'命令止', toolCallId, …}}` | **可丢**：`onerror` 空实现（`2165`）；增量只是前缀，最终以 `/events` 的 `message/assistant` 为准；`done` 后 4s 兜底收气泡（`2157-2163`） |
| `GET /watch?session=` | `page.js:2231` | `{kind:'ready', dirs, truncated?}` / `{kind:'gap'}` / `{kind:'change', event:{path, kind}}` | `gap` ⇒ **整块重取**（`2261-2270`）；`truncated` 如实说；`onerror` 空实现（`2243`） |
| `GET /terminal/events?id=` | `page.js:6544` | `{kind:'chunk', text}` / `{kind:'snapshot', text}`（整段覆盖）/ `{kind:'status', status:{kind:'exited'}}` | `snapshot` 幂等覆盖（重连安全）；`exited` 后关流并标死（`6561-6565`）；`onerror` 空实现 |

### 4.4 本地存储（6 个 key，全部 `localStorage`）

| key | 值 | 证据 | 语义 |
|---|---|---|---|
| `daluo.view` | `'projects' \| 'sessions'` | `1496`、`1512` | 侧栏视图（布局选择，只记这台浏览器） |
| `daluo.session` | `{root, name}` JSON | `7631`、`7642`、`7648`、`5120` | 恢复上次在看的会话（**连根一起记**，防跨根重名串台） |
| `daluo.wsCollapsed` | `'1' \| '0'` | `5138`、`7616` | 侧栏收起 |
| `daluo.dock` | `'1' \| '0'` | `5419`、`7570` | 右栏展开 |
| `daluo.dockFull` | `'1' \| '0'` | `5432`、`7571` | 右栏全屏 |
| `daluo.dockW` | 像素串 | `7481`、`7495`、`5443` | 右栏宽度 |

**不**在 localStorage 的偏好（跨浏览器同源，存服务端 `settings.json` 的 `ui.*`）：
`theme` / `fontSize` / `scale` / `sendWhileBusy` / `processDisplay` / `goalMode` + `models.default`
（`page.js:141-171`；服务端形状见 `server.ts` 的 `GET /settings`：`{file, profile, values:{…}}`）。

### 4.5 全局变量 / 注入占位符 / 注入点

| 名称 | 证据 | 说明 |
|---|---|---|
| `__DALUO_BRAND_MARK_BOX__` / `__DALUO_BRAND_MARK_PATH__` | `assets.ts:32-33`，替换在 `assets.ts:52-54` | `UI_JS` 里唯一需要注入的东西；真值来自 `brand.ts`（单一来源）。`page.js` 里的 `brandMark()`（`2478-2493`）读这两个常量 |
| `UI_CSS` / `UI_JS` | `assets.ts:49`、`52` | 运行期**读盘**（`readFileSync`），缺文件 fail-loud（`assets.ts:36-46`）；构建时拷进 `dist/` 同目录 |
| `<style>`（UI_CSS） | `html.ts:35` | 页面样式内联（`style-src 'unsafe-inline'` 是 CSP 的一部分） |
| `<style id="user-theme">` | `html.ts:274` | 用户主题覆盖，注入在页面样式**之后** ⇒ 用户优先（`themeStyleTag`，`server.ts:1486`） |
| `<script src="/ui.js">` | `html.ts:275` | 唯一页面脚本；CSP `script-src 'self'`（`static.ts:41-42`） |
| `pageScripts`（**盘点期间刚落盘**） | `html.ts:24-31`、`html.ts:275`；`spec/plugin-page.md:164-178` | 页面侧插件贡献的同源脚本，写在 `/ui.js` **之前**（parser-blocking 覆盖层）。`spec/plugin-page.md`（191 行，状态「已落地 2026-11-02」）**明令不做** dsh 式客户端插件体系：no `dsh.client` / `__ModuleLoader__` / bundle combo / slot / **HMR**（该文件 `150-153`、`159`） |
| `themeStyleTag` / `pageAssembly` / `listScripts` / `listAssets` | `server.ts:1486-1492` | `/` 路由的三处注入来源；有素材挂载时 CSP 追加 `media-src 'self'` |
| CSS 变量写入点 | `--ui-scale`（`page.js:89`）、`--daluo-chat-content-width`（`page.js:109`）、`--dock-w`（`page.js:5454`、`7456`）、`--daluo-content-font-size` / `--daluo-content-font-delta`（`page.js:118-119`） | JS 与 CSS 的接缝**只有这 5 个变量** |
| `document.documentElement.dataset.theme` | `page.js:5080` | 主题唯一真源（`light`/`dark`），CSS 选择器 `:root[data-theme="dark"]`（`page.css:210` 等 6 处） |

---

## 5. 状态与渲染机制

### 5.1 有没有中间状态层？——**没有**

页面是「**模块级变量 + DOM 即状态**」：约 50 个 `var` 挂在 IIFE 顶部（`page.js:1-60`、`231-257`、`3564-3568`、
`3820-3828`、`4680`、`4909-4922` 等），事件到达 → 直接改 DOM 或改几个变量 → 必要时整块重画某个容器。
**没有 store、没有 reducer、没有虚拟 DOM、没有订阅表**。可丢弃派生态**大量从 DOM 反解**：

- 回合导航条：从 `.msg.user` 节点数量与位置反解（`page.js:3047-3089`）
- 拖拽排序的当前顺序：从 `.sessrow` 的 DOM 顺序反解（`page.js:1312-1317`）
- 会话行是否归档：从行内 `.badge-archived` 反解（`page.js:4635-4639`）
- 文件树「哪些层展开着」：从 `[data-open="1"]` 反解（`page.js:7258-7263`）
- 当前模型显示值：**不**从 DOM 反解，存在 `currentModelName`（`page.js:3569`）

React 迁移必须把这些反解改成显式状态，否则会与 React 的渲染模型打架（见 §7 风险 9）。

### 5.2 模块分区（按注释锚点 / 函数锚点，共 45 段）

| # | 行范围 | 内容 |
|---|---|---|
| 1 | `1-59` | IIFE 头部：`$` 助手、`current`/`es`/`seen`/`tools`/`askId`/`rawBySeq`/`cmdRows`/`appList`/`titleOf`、`prefs` 缺省 |
| 2 | `33-65` | `ui-scale-core`（纯函数）：缩放解算（判据切出来跑真输入） |
| 3 | `67-135` | 缩放落地 / `layoutViewport` / `toLayoutPx` / `publishColumnWidth` / `applyPrefs` / `setSeg` |
| 4 | `140-230` | 偏好读写（`/settings`）+ 插件设置行（`/plugin-ui`） |
| 5 | `231-258` | 流式/队列/乐观节点等全局状态 |
| 6 | `259-274` | `age-core`（相对时间六档） |
| 7 | `276-305` | DOM 助手 `el`/`stream`/`atBottom`/`scroll`/`add`/`addSeq`（检索跳转 + flash） |
| 8 | `306-329` | `note()` 回执（设置面板内 vs 会话流） |
| 9 | `331-536` | `md-core`（Markdown 解析，纯函数） |
| 10 | `538-560` | `ref-core`（`@` 提及光标语法） |
| 11 | `562-673` | 行内渲染 + `hl-core`（自写词法高亮） |
| 12 | `676-760` | `mdRender` + 工具卡工具函数（`tool-core` 段） |
| 13 | `758-813` | `toolCard()`（工具卡 DOM + 展开/停止） |
| 14 | `815-945` | `traj-core`（轨迹拍平/过滤/计数，纯函数） |
| 15 | `952-1230` | `renderTrajectory()`（表 + 详情面板 + 键盘焦点 + 面板拖高） |
| 16 | `1231-1245` | 会话页签 `syncTabs` / `setMode` |
| 17 | `1247-1289` | 会话搜索（本地标题 + 服务端正文 + 命中区） |
| 18 | `1291-1426` | 侧栏分组渲染 `renderGroup` + 状态点 + 拖拽排序 |
| 19 | `1427-1520` | 工作区菜单 / 切根 / 视图页签 `applyView` / `setView` |
| 20 | `1521-1650` | `sidebar-view-core`（平铺行序）+ `renderFlat` + `loadSessions`（三态 + revision） |
| 21 | `1651-1785` | 行菜单 / 行内改名 / `sessionOp` / `resetSessionView`（单一复位点） |
| 22 | `1786-1851` | `subscribe()`（`/events` 接线 + 一次拉回）+ `探运行态` |
| 23 | `1853-2085` | 审批条（`showAsk` / 选项 / 提问档 / 应答 / 授权账本） |
| 24 | `2087-2290` | 流式气泡（`openLive`）+ 命令帧落卡 + `/watch` 接线 + `dropLive` |
| 25 | `2290-2648` | `present-core`/`copy-core`/`stats-core`/`sysline-core`/`fold-core`/`dockw-core`/`order-core`/`rail-core` 纯函数 + 动作行 + `forkAt` |
| 26 | `2644-2856` | todo 呈现 + 轨迹详情页签 + 统计 + 折叠 `sealTurn` |
| 27 | `2857-2920` | `dockPresentation`/`clampDockWidth`/`railWidthNow`/`activeTurnIndex`/`shouldShowToBottom` |
| 28 | `2920-3100` | 上下文芯片 / 统计 / todo dock / 队列变更判定 `队列可能变了` |
| 29 | `3102-3316` | **`render(ev)` 事件分发（核心）** |
| 30 | `3318-3422` | 计划模式芯片 / `metaOf` / `谁发给谁` / 附件上传 |
| 31 | `3424-3491` | `send()` / `stopRun()` |
| 32 | `3493-3790` | picker / 模型座位与菜单 / 工作区 / 模型切换 |
| 33 | `3790-4390` | 设置面板（通用 / 模型设置页 / 插件页 / 提供方表单与测连通）+ `openSettings` |
| 34 | `4390-4500` | `syncPlaceholder` / `syncSend` / `setRunning` / `@` 引用 |
| 35 | `4502-4580` | 斜杠命令菜单 + `renderSysPrompt` |
| 36 | `4576-4742` | 宿主动作（reveal / open-with）/ 会话头菜单 / 标题改名 / 权限档芯片 |
| 37 | `4744-4920` | `menu-pos-core`/`slash-core`/`ctx-core`/`usage-core`/`think-core`/`pref-core`/`queue-core` |
| 38 | `4921-5140` | 队列面板 + `ime-core` + composer 按键 + 主题 + hero + `newSession` + 侧栏收起 |
| 39 | `5143-5540` | **dock 全部**（`dock-core`/`dock-menu-core`/注册表/标签渲染/开关/布局/两个页工厂） |
| 40 | `5549-5682` | 任务（菜单 + 底部段 + 轮询）+ `jobs-core` / `git-core` |
| 41 | `5688-5804` | git 页 / diff 页 / 分支芯片 |
| 42 | `5806-6600` | 终端（键盘/屏幕轮询/鼠标/resize/diff 打开/ANSI 渲染/键位/页/引导页）+ 图标生成区段 |
| 43 | `6606-6870` | `icons-core`（**生成区段，别手改**；生成器 `.scratch/dsh-style-port/port-icons.mjs`） |
| 44 | `6873-7460` | 文件树（懒展开/搜索/图标分类/增量重取）+ 预览 + 版本探针 + 拖宽 |
| 45 | `7460-7661` | 首屏：段头搜索、全局快捷键、事件监听、dock 恢复、`loadSessions`/`restoreSession` |

### 5.3 事件绑定方式

- **直接赋值 `onX =`**（不是 `addEventListener`）：`$('id').onclick = ...`、`.oninput`、`.onkeydown`、
  `.onsubmit` 遍布全文；文档级用 `addEventListener`（`click` 收起菜单 `page.js:7576`、`keydown` 快捷键
  `7606`、`Escape` 若干处）。
- **闭包捕获 + 就地重画**：菜单按钮的 `onclick` 直接闭包 `item`/`tab`/`row`，点击后调 `renderX()` 整块重画。
- **同一动作的多个入口共用一个函数**（迁移要保住这个「一处状态」的性质）：
  - 搜索：`#nav-search` 与 `#ws-search` 都走 `openSessionSearch()`（`page.js:7612`、`7534-7541`）
  - 设置：`#settings`、`#nav-plugins`、模型菜单「管理模型」都走 `openSettings(page)`（`4351`、`7618`、`3620`）
  - 会话动作：侧栏行菜单与会话头 ⋯ 共用 `sessionMenuButtons()`（`1675-1711`，`4618-4631`）
  - 任务：会话头菜单与侧栏底部段共用 `renderTasks`/`loadTasks`（`5555-5608`）
- **`stopPropagation` 是承重的**：`#nav-plugins` 不加会被「点外面关设置」当场关掉（`page.js:7613-7618` 注释记录了这个 bug）。

### 5.4 渲染函数与增量更新点

| 渲染方式 | 例子 | 增量点 |
|---|---|---|
| 整块重画容器 | `loadSessions`（`1586-1600`）、`renderQueue`（`4933`）、`renderModelMenu`（`3608`）、`renderTrajectory` 的 `paint()`（`1048`） | 先 `textContent=''` 再重建 |
| 就地追加一条 | `addSeq` / `add`（`289-305`） | 只在贴底时自动滚 |
| 就地改一个节点 | `tool/result` 改工具卡（`3196-3217`）；`command/done` 改命令行（`3241-3247`）；`feedback/*` 改按钮（`3254-3263`）；`live` 帧追加正文（`2142-2156`） | 这是「流式」的关键：**不重画整条消息** |
| 就地替换 | 乐观用户节点 `replaceWith`（`3131`）；标题行内改名 `replaceWith`（`4648`）；行内改名（`1729`） | |
| 只改属性/类 | `setRunning`（`4420-4427`）、`syncSend`（`4405`）、`applyDockLayout`（`5440`）、`renderAccess`（`4682`） | |
| 订阅驱动的批量重取 | `/watch` → `refreshDirs` / `probeVersion` / `git.reload`（`2246-2281`） | 去抖 600/800ms |

**`render(ev)` 的分发结构**（`page.js:3102-3316`）是迁移的首要靶子：`if (ev.type === ...)` 长链，
每个分支要么画（`addSeq`）、要么就地更新、要么**显式 `return` 表示不画**，末尾兜底
`addSeq(el('div','meta', metaOf(ev)), ev.seq)`——**新事件类型不表态就会把原始 type 印给用户**
（`page.js:3289-3300` 的注释与 `event-render-coverage.test.ts` 就是为这件事立的闸）。

---

## 6. 视觉 / 样式依赖

### 6.1 CSS 变量层（`page.css` 1828 行，586 个变量定义）

| 层 | 行范围 | 说明 |
|---|---|---|
| **过渡层**（旧短名 → dsh 语义位） | `page.css:1-24` | `--fg/--muted/--line/--soft/--bg/--accent/--warn/--danger/--hover/--active/--user/--hl-*` 一律指向 `--daluo-alias-*` / `--daluo-specific-*`，**不许写字面色**（`theme-tokens.test.ts` 有专门的判据） |
| **会话区度量** | `page.css:26-34` | `--daluo-chat-content-width: clamp(680px,64%,920px)`、`--daluo-composer-card-max-width`、次要字号 |
| **界面缩放** | `page.css:36-55` | `--ui-scale`（唯一写入点 `page.js:89`）、`--ui-vw/--ui-vh`（= `100vw ÷ scale`）、`zoom: var(--ui-scale)` |
| **字体与动效** | `page.css:61` | 两套字体栈（正文 / 代码，代码栈**刻意不带裸 monospace**）、`--daluo-ease-*`、`--daluo-transition-*` |
| **static 层**（色阶） | `page.css:65-208`（亮）/ `210-378`（暗，另见 `379`/`603`/`627` 三个补充暗块） | 亮暗只差 `neutral-bluish-60` 一个值 |
| **alias 层**（语义位） | 紧接 static 之后，亮暗各一块 | 组件只该用这一层 |
| **specific 层**（少数专用位） | 同段（如 `--daluo-specific-bubble`、`-sidebar-fill`、`-input-major`，`page.css:200-208`） | |
| **排印（`--daluo-font-*`，221 处；判据按 dsh 的 180 条 `--dsw-font-*` 逐条对）** | `page.css:409-593` | 全部 `calc(Npx + delta)` 形态，随「对话字号」一起缩放 |
| **阴影/描边** | `page.css:594-601`（`--daluo-shadow-lv1..3`、`elevation-stroke-color`、`mask-blur`） | composer 卡片与浮层的分离靠它 |
| **圆角曲率 / 滚动条** | `page.css:404-420`（`@supports (corner-shape:…)`）、`648-660`（`@supports not selector(::-webkit-scrollbar)`） | 两处 `@supports` 门**是承重的**（判据钉住） |

快照对照物：`packages/server/tokens.dsh.json`（亮暗各 163 条 static/alias/specific + 180 条字体 token），
`theme-tokens.test.ts` 逐条比对。

### 6.2 主题选择器与切换

- 唯一真源：`:root[data-theme="light"|"dark"]`（`page.css:210`、`379`、`603`、`627`、`1642`）；
  JS 只改 `document.documentElement.dataset.theme`（`page.js:5078-5081`）。
- `system` 档靠 `window.matchMedia('(prefers-color-scheme: dark)')` 求值（`page.js:5079`），**没有**监听变化。
- 用户自定义主题 CSS：`<style id="user-theme">`（`html.ts:274`），由 `themeStyleTag(homedir())` 注入。

### 6.3 `zoom` / 缩放

- `zoom: var(--ui-scale)` 挂在 `:root`（`page.css:55`），把整页（含 0.5px 线与间距）一起放大。
- 档位：`auto | 1 | 1.25 | 1.5 | 2`；自动档取 `min(w/1280, h/800)` 并只落 `[1, 1.5, 2]`
  （`page.js:42-64`；纯函数 `resolveUiScale`）。
- **两套坐标**：`getBoundingClientRect`/`clientX` 是缩放后的，`style` 长度/`innerWidth`/`scrollTop` 是缩放前的
  ⇒ 所有「矩形喂回 style」的地方必须过 `toLayoutPx`/`toLayoutRect`（`page.js:81-85`），视口尺寸必须走
  `--ui-vw/--ui-vh`（判据：`ui-scale.test.ts` 明令**不许出现裸 `100vw/100vh`**）。
- `layoutViewport()`（`page.js:73-75`）是唯一读视口尺寸的口；`dockPresentation` 按**布局空间宽**判形态
  （`page.js:5446`）。

### 6.4 响应式与 dock 形态判定

- **只有一条断点逻辑**：`dockPresentation(winW, railW, wantedPx)`（`page.js:2851-2866`，纯函数）——返回
  `side`（并排，宽度夹到 `[320?, 窗口 - rail - 对话最小宽]`）或 `fullscreen`（装不下两个）。
  `applyDockLayout()` 是唯一调用点（`page.js:5440-5467`）。
- `railWidthNow()`（`page.js:2873-2876`）：左栏展开 280 / 收起 56（CSS 变量 `--rail-w`）。
- 其余响应式只有 `@media (prefers-reduced-motion: reduce)`（`page.css:1054`、`1220`、`1365`、`1614`、`1619`、`1716`）
  与 `@media (hover: hover)`（`page.css:1801`）。**没有移动端布局**。

### 6.5 字体 / 字号设置

- 设置项 `fontSize`（步进 1px，`page.js:4894-4902` 的 `stepFont`）+ CSS 变量
  `--daluo-content-font-size` 与 `--daluo-content-font-delta`（**字号与行高一起走**，`page.js:113-129`）。
- 只影响对话内容，不动侧栏/头部密度（`html.ts:194` 的说明文字）。

---

## 7. 迁移风险清单

> 这一节的每一条都可能让「重建看起来完成、实际漏功能」；按危险度排序。

### 7.1 判据是**源码文本**断言（最大风险）

`ui.test.ts` 与 14 个 `ui-*.test.ts` 大量做法是：读 `UI_JS`/`UI_CSS` 字符串 → 切片 → `toContain` /
`new Function(纯函数区段)` / 正则结构门。React 重建后：

| 判据 | 钉的是什么 | 迁移后 |
|---|---|---|
| 判据 2（`ui.test.ts:135-163`） | `js === UI_JS`、`toContain("new EventSource('/events?session=")`、`fetch('/chat'`、`mdRender(md, mdParse(part.text))`、`toolCard(part)`、`setAttribute('data-state', …)` | **必红**（源码形状变了） |
| 判据 3+4（`ui.test.ts:226-247`） | 页面与脚本**零 http(s) 外部地址**、**零 `innerHTML`** 子串 | React 运行时 bundle 里含 `innerHTML` 字样 ⇒ **必红**；需改成「零网络请求 + 零 `dangerouslySetInnerHTML`」的等价门 |
| 判据 11（`ui.test.ts:453-481`） | `[hidden]{display:none!important}` 守卫（`page.css:665`）+ 作者样式不许翻盘 `hidden` | 可平移（CSS 仍在） |
| 判据 22（`ui.test.ts:1449-1508`） | 品牌/图标/hero、**图标一律内联 SVG**、零外部资源 | 可平移，但要保证图标不改成 icon font/外链 |
| 结构门「`/ui.js` 必须先能解析」（`ui.test.ts:379-411`） | `new Function(UI_JS)` | Vite 产物是 ESM，不能 `new Function`；判据要换成「构建产物可被浏览器加载」 |
| 结构门「过程诊断不进会话流」（`ui.test.ts:412-427`） | `note(...)` 的文案白名单（禁「已发送/等待/正在…」） | 可平移（把 note 换成 toast API 后同样可扫） |
| 「回执落在用户正看着的面」（`ui.test.ts:428-452`） | 设置面板开着时回执写 `#setnote` | 需要显式设计（toast 宿主按「当前前台面板」路由） |
| `event-render-coverage.test.ts:53-98` | `render()` 的 `if (ev.type === …)` 链 + `metaOf` 文本切片，**每种事件类型必须表态** | **必红**；但这是最有价值的一条——React 版应保留「显式映射表 + 覆盖测试」，否则线上又露原始 type |
| 纯函数区段判据（`ui-scale`/`ui-markdown`/`ui-refs`/`ui-command`/`ui-queue-resync`/`ui-watch`/`ui-sidebar`/`ui-dsh-metrics`/`theme-tokens`） | 用 `*-core:start/end` 标记切出源码，`new Function` 求值 | **必须把 41 个纯函数区段原样搬成 TS 模块并保留同名函数**，或同 commit 重写判据 |
| `check:web-endpoints`（`scripts/check-web-endpoints.ts`） | 扫 `packages/server/src/ui/page.js` 的 `fetch` 字面量 | 文件不存在 ⇒ 字面量 0 ⇒ **exit 2（闸自身失效）**；必须同 commit 改扫描面（TS/TSX + 新的调用方式） |
| `check:templates`（`scripts/check-embedded-templates.ts`） | 只检 `html.ts` 的 `uiHtml` 模板（`TARGETS` 里唯一一项，`minLines: 200`） | 若 `html.ts` 只剩一个 `<div id="root">`，区间 < 200 ⇒ **exit 2（闸门失效）**；该闸会自然退役，但必须显式删除/改锚，不能留着假绿 |
| `check:source-budget`（`scripts/source-budget.json`） | 单文件 800 行 redline；`page.js` 7661 行是**grandfathered** 例外 | 拆成多个 TSX 文件正好合规；但把 7661 行拆成 >800 行的单文件会红 |

**结论**：迁移必须与「判据重写」同 commit，且**先把纯函数区段抽成独立模块**（保住 41 段里最有价值的行为判据），
再换渲染层。否则会陷入「全部判据删掉 → 没有任何东西拦回归」的最坏情况。

### 7.2 构建形态与分发（零构建红线被打破）

- 现状：**零构建单文件**（一个 `html.ts` + 两个真资源文件），`scripts/build.ts` 把 `page.css`/`page.js`
  平铺拷进 `dist/`，`verify-install` 断言 tarball 里有它们（`assets.ts:15-25` 记了这条不变式与踩过的坑）。
- 改成 Vite 后：产物变成 `index.html` + 带 hash 的 `assets/*.js|css`，分发物形态变了 ⇒
  ①`scripts/build.ts` 要拷整个 `dist/web/`；②`verify-install` 断言要跟着改；③`/` 路由要能服务静态资源
  （现在只有 `/`、`/ui.js` 两条内建路径，`内建UI路径` `server.ts:4215`）。
- `cache-control: no-store` 的现有理由（URL 无版本指纹）在带 hash 的产物上**可以放松**，但 `/`（HTML 外壳）
  仍必须 `no-store`，否则「新进程 + 旧页面」的老 bug 会回来（`ui.test.ts:107-133` 明确断言 `/` 与 `/ui.js` 都是 `no-store`）。

### 7.3 CSP

`DEFAULT_STATIC_CSP`（`static.ts:41-42`）：
```
default-src 'none'; img-src data:; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'
```
- `script-src 'self'` ⇒ **不许 inline script、不许 eval/new Function**。Vite **dev 模式**（inline module + HMR ws）
  在这个 CSP 下**跑不起来**；必须用 `vite build` 的产物验收。React 生产构建无 eval 可以过。
  这不只是 CSP 的约束：`spec/plugin-page.md:150-159` **明确把 HMR 列为不做**（「不假装有 HMR」），
  所以「用 dev server 开发、热更新验收」这条路在本仓是**双重不允许**——开发期也只能 `build + 起真服务 + 手动刷新`。
- `img-src data:` ⇒ 图片只能内联 data URI；React 版若用 `svg` 文件也没问题（同源），但**不能**引外链。
- `style-src 'unsafe-inline'` ⇒ CSS-in-JS / inline style 可用。
- `connect-src 'self'` ⇒ 所有 fetch/SSE 必须同源（现状已如此）。
- 页面侧插件脚本注入（`html.ts:24-31`、`275`）需要同源脚本；有素材挂载时追加 `media-src 'self'`（`server.ts:1492`）——
  这条**进行中**的改动会与 React 的 asset serving 撞车（插件脚本 vs 打包产物谁先加载）。

### 7.4 `UI_JS` / 品牌占位符 / `/ui.js` 路由

- `UI_JS` 现在是**读盘 + 字符串替换**（`assets.ts:52-54`）；品牌几何来自 `brand.ts`，被 `brand-mark.test.ts`
  三处同源钉死（`html` 侧栏 / hero 的 page.js / favicon）。
- 迁移后：品牌 SVG 变成 React 组件（`<BrandMark/>`），favicon 仍是 data URI（`brandFaviconHref()`），
  判据要改成「同一个 path 字符串出现在三处」的等价断言。
- **注意**：`brand-mark.test.ts:52-59` 有一条「路径里不许出现反引号或 `${`——它要被注入 UI_JS」的判据，
  这条在 React 版**会失去理由**（不再注入模板字面量），要显式退役。

### 7.5 内联模板 / 转义 / 生成区段

- 现状**全程 `textContent` + `createElement`，零 `innerHTML`**（`page.js:276-281` 的 `el()` 是唯一建节点入口；
  判据 3+4 钉住）。React 天然更安全，但要禁 `dangerouslySetInnerHTML`，Markdown 渲染仍是「解析成 AST → 建元素」
  （React 版可以继续用现有 `md-core` 解析器 → 渲染成 React 元素，**不要**改成 `marked` + `innerHTML`）。
- **两个生成区段别手改**：`icons-core`（`page.js:6606-6870`，生成器 `.scratch/dsh-style-port/port-icons.mjs`）、
  `ansi-core`（`page.js:5945-6231`，源 `packages/core/src/terminal/ansi.ts`，生成器 `.scratch/dsh-style-port/port-ansi.mjs`）。
  迁移必须**重新生成到新位置**，不能复制粘贴后放任漂移。
- 终端 ANSI 渲染（`applySgr`/`replayLine`/`spansOf`/`resolveStyle`/宽字符）是**独立的 300 行子系统**
  （`page.js:6012-6330`），重建成本高、收益低（见 §8）。

### 7.6 全局监听 / DOM 反解 / 重画导致的真实 bug（会重演）

页面里有一类反复出现的缺陷，React 重建必须**在设计上避免**，不能靠记忆：

1. **点外面收起把自己关掉**：`#nav-plugins` 必须 `stopPropagation`（`page.js:7593-7600`，`#settings` 在 `4351-4355` 是同一个坑的第一次）。
2. **重画导致 `isConnected === false`**：设置面板的「点外面」判定必须放过已被重画摘掉的节点
   （`page.js:4361-4367`，注释记了两次栽跟头）。
3. **状态/清理函数放错作用域**：`stopClock` 曾声明在 `subscribe()` 里、被外层 `dropLive()` 调用 ⇒
   `ReferenceError` 把整条助手消息渲染打断（`page.js:246-252`）。
4. **`var` 提升但赋值没提升**：`appList` 必须在顶部声明，否则首屏那次 `loadApps()` 直接 return，
   应用钮永远不出现（`page.js:11-19`）。
5. **同一动作两处入口、状态各写一份**：搜索/设置/会话菜单/任务都收成了单一函数（§5.3）；
   React 里对应的是「同一份 context/store」，不是两个 `useState`。
6. **视图复位散着就必漏**：`resetSessionView()`（`page.js:1764-1784`）是唯一复位点，13 项状态一起清。

### 7.7 已有测试钉着的页面行为（权威清单）

`ui.test.ts`：**13 个 describe / 65 个 it**（`grep -c` 实测）。逐条对照（★ = 面向页面行为，非纯服务端）：

| 判据 | 名称/覆盖点 | 位置 |
|---|---|---|
| 1 | `/` 带 cookie 200 + CSP + `no-store`；无 cookie 401 | `ui.test.ts:107` |
| 2 | `/ui.js` 发得出且真接了 `/events`、`/answer`、`/sessions/export`、`/chat`；`js === UI_JS` | `135` |
| 40 | 结构化权限呈现：选项来自事件、改后批准走输入、授予可数可撤 | `164` |
| 3+4 | 零外部引用、零 `innerHTML` | `226` |
| 回归样本 | 导出链接不带死链；审批条先问 `/running`（`stale` 态） | `248` |
| 侧栏呈现 | 分组可收起、有新会话入口、不预建空文件 | `269` |
| 文件面板 | 真接 `/files` 与 `/file`，错误显示服务端 `code` | `292` |
| 全量按名搜索 | 打字走 `/refs` 搜整个工作区，点目录下钻、点文件预览、截断如实说 | `332` |
| 结构门 | `/ui.js` 必须先能解析 | `379` |
| 结构门 | 过程诊断不进会话流 | `412` |
| 结构门 | 回执落在用户正看着的面 | `428` |
| 11 | `hidden` 不被作者样式翻盘 | `453` |
| 12 | 输入法组合中不许发送 | `483` |
| 13 | 消息头时间戳 + 复制只拿正文 | `523` |
| 任务面板 | `todo/update` 驱动 dock 卡，不重复塞流 | `578` |
| 14 | 回合折叠口径（≥2 才折、失败不折、跳转不折） | `591` |
| 15 | 进行中气泡的思维链单独一块 | `662` |
| 16 | 输入队列面板两档分清；运行中走队列不 `/chat` | `689` |
| 18 | 设置面板五项都挂真行为、越界值纯函数夹住 | `736` |
| 17 | 行操作（悬停菜单/行内改名/归档开关/删除两步） | `783` |
| 20 | 工作区菜单式切换 + 侧栏按根分组（别的根只读，点它=先切根） | `812` |
| 19 | 刷新回上次会话（视图态存本机，找不到安静空态） | `877` |
| 21 | 工具卡优先用工具自带人话标题 | `900` |
| 26 | 工具调用只占一行、失败仍吵 | `932` |
| 39 | 目标模式（缺省关） | `974` |
| 38 | 右栏可拖宽（夹取纯函数、只记本机、键盘可调） | `987` |
| 37 | 侧栏拖拽排序（移动一格纯函数、只有活动组能拖） | `1030` |
| 36 | 消息动作行的「分支」（从这条分叉，失败照实转出） | `1057` |
| 35 | 语法高亮是自写词法、认不出的语言不着色 | `1080` |
| 34 | 行菜单「分支」（复制成新会话，源保留） | `1136` |
| 33 | 存量会话里说话 = 续跑（不另开） | `1157` |
| 32 | 行状态点（等你拍板 > 运行中 > 不画） | `1181` |
| 31 | GFM 表格 | `1198` |
| 30 | 会话顶栏 + 对话/轨迹页签 | `1245` |
| 29 | 回合导航条 + 回到最新（刻度按真实用户消息数） | `1279` |
| 28 | 会话统计行（数据全从事件来，空会话不画） | `1321` |
| 27 | 跑着时有停止且真接 `/interrupt` | `1376` |
| 24 | 系统注入的用户消息不画成人的气泡 | `1390` |
| 25 | assistant 正文不装气泡、用户仍有气泡 | `1419` |
| 23 | 插件行页面只画、读写走 `/plugin-ui`、没插件不画 | `1430` |
| 22 | 外观层：品牌/图标/hero、无外部资源（内联 SVG） | `1449` |
| 轨迹 | `/trajectory` 真答派生投影（只读/重算/每格带 seq） | `1509` |
| 变更条 ×2 | 探针四档纯函数；`/file` 记版本 + tool 事件触发 + 重载钮 | `1545`、`1560` |
| 提供方 ×4 | 增改删/设为当前、密钥只写不读、热替换、测连通原话转出 | `1578`、`1647`、`1699`、`1739`、`1815` |
| 反馈端点 | 记/撤/读走 core；不合规 400、缺 session 400、无 cookie 401 | `1877` |
| 死根 ×2 | 收成一行、可展开；菜单能移除登记 | `1928`、`1941` |
| 斜杠命令 ×2 | 识别规则（路径不误当命令）；菜单与发送分流 | `1960`、`1987` |
| 视图复位 | 复位只有一处，换会话与「＋ 新会话」都走它 | `2010` |
| 反馈不画行 | 两种反馈事件都 `return` | `2043` |
| 侧栏收起 | 折成 56px rail（列宽与控件尺寸） | `2071` |
| 上下文芯片 ×3 | 百分比纯函数、窗口来自 `/provider`、`/tokens` 兜底 | `2101`、`2116`、`2133` |
| sys prompt | 内容从事件来、折叠态一行字 | `2145` |
| 宿主动作 | 两颗钮在会话头、清单空不摆 | `2168` |
| 动作行反馈 | 复制反馈不吃图标、任务面板嵌住形状 | `2209` |
| ⋯ 菜单 | 与侧栏行菜单共用构造器；改名落标题行内 | `2244` |
| 权限档芯片 | 芯片在 composer 左侧；取值链；用户双向切 | `2288` |

**其余 14 个 UI 判据文件**（同为源码切片 + 纯函数求值）：
`ui-scale.test.ts`（缩放解算/三个 CSS 落点/坐标换算/设置接线 + 4 条变异）
`ui-sidebar.test.ts`（顶部动作列/视图页签/任务段/项目行字形 + 4 条变异）
`ui-markdown.test.ts`（块级/围栏/行内/表格/链接白名单/结构门）
`ui-refs.test.ts`（`@` 语法五种形态 + 结构门）
`ui-command.test.ts`（命令尾部截断/收场文案五档）
`ui-queue-resync.test.ts`（队列可能变了/词表同源/拉取点只有三处 + 变异）
`ui-watch.test.ts`（变更命中：预览三档 + 文件树四档 + 坏输入）
`ui-send-order.test.ts`（先插我这条再插运行态/就地认领/失败清乐观节点）
`ui-dsh-metrics.test.ts`（列宽/composer 卡片/动作行/按钮语言/轨迹表/文件面板 + 7 条变异）
`theme-tokens.test.ts`（三层 token 逐条对 dsh 快照、过渡层、排印 180 条、阴影、圆角配对 + 5 条变异）
`model-catalog.test.ts`（提供方分组/失败隔离/一体选择/自绘菜单形态/键盘/座位标签/落点）
`search.test.ts`（判据 6：页面真接 `/search`、命中可点且跳到那一条）
`sessions-revision.test.ts`（页面侧带 revision、认 `unchanged`、只在同档筛选时带）
`upload.test.ts`（判据 8：附件入口按钮 + 拖放、真接 `/upload`、三条如实）
`event-render-coverage.test.ts`（每种事件类型必须表态 + 提问专门呈现 + 分支摘要带出处）
`brand-mark.test.ts`（几何/三处同源/取色/反引号禁令）
`check-templates.test.ts`（闸自身：提前闭合判据 + 自证会红 + 阴性对照）

### 7.8 其它

- **无 i18n**：所有文案硬编码中文（`html.ts` 与 `page.js` 内联）。若将来要英文，迁移是唯一低成本窗口——
  但不在本次范围内。
- **无路由**：单 URL（`/`），所有「视图」都是内存态（唯一持久化的是 6 个 localStorage key + 服务端 settings）。
  React Router 不是必需品；若引入，要保证「刷新回到上次会话」的语义不被 URL 打乱。
- **插件设置行**（`/plugin-ui`）是数据驱动、页面只画（`page.js:176-207`）——React 版应做成通用
  `renderRow(row)`，不要为每个插件写组件。
- **并发改动（盘点期间实时发生）**：`server.ts`/`html.ts`/`static.ts`/`plugin-page.ts` 正被另一个写者改（页面侧插件脚本 +
  `/plugin-assets`/`/plugin-data` 静态面），`spec/plugin-page.md` 在我盘点过程中**刚落盘**（2026-11-02，191 行）。
  它的「演进 §2」（`spec/plugin-page-history.md:26-185`）明确写「迁移**不改变**本接缝」——冲突面**不在接口**
  （script / assets / json 三面与渲染框架无关），而在：① `/` 的 `<script>` 注入顺序（插件脚本在 `/ui.js` **之前**）
  在 Vite 产物下要重新定义「谁是页面脚本」；② 该 spec 禁止 HMR / slot / bundle ⇒ Vite **只能出生产构建**、
  不能用 dev server 验收（见 §7.3）。
  另：该 spec 声称「Web 端迁 React/Vite 的立项（`TODO.md`）」，但我在 `TODO.md` 里只找到 `TODO.md:783-786`
  的「页面资源的单文件体量」（触发条件 = 再长一个量级 / 两人同改一屏），**未定位到独立的 React/Vite 立项条目**（未核实）。

---

## 8. 功能分级

分档依据：**用户高频路径优先**（每次会话都会经过的 → 首版；每天用几次的 → 第二阶段；偶尔/诊断/边缘 → 可延后）。
括号里是「不做的代价」。

### P0 — 必须首版就有（缺一条产品不可用）

1. **侧栏会话列表**：项目/会话两档、本地标题搜索、归档开关、切工作区、恢复上次会话、运行/待拍板状态点。
   （缺 = 找不到会话，产品等于不能用）
2. **对话流渲染**：`/events` 重放 + 增量、seq 去重、用户气泡、assistant Markdown（含表格/代码高亮）、
   工具卡（一行摘要 + 展开 + 失败默认展开 + 命令实时输出）、回合折叠、回合导航条、统计行、动作行（复制/分支/反馈）。
   （缺 = 不能读结果）
3. **composer 全链路**：发送/运行中排队/插话/停止、`@` 引用、`/` 命令、附件上传、模型座位、权限档芯片、
   上下文芯片、输入法保护、乐观节点认领。
   （缺 = 不能干活）
4. **审批条**（permission + question 两档）+ 授权账本（可撤销）+ `stale` 态判定。
   （缺 = 工具一要权限就卡死）
5. **设置面板：通用设置 + 模型页**（主题/字号/缩放/跑着时发送/回合过程/目标模式 + 提供方增删改测 + 默认模型）。
   （缺 = 不能切模型/改外观）
6. **右栏：文件树 + 文本预览 + 变更条**（读代码是最高频的右栏用途）。
7. **视觉基本盘**：token 层逐字保留、主题切换、字号、缩放（含两套坐标换算）、侧栏收起、右栏收起/拖宽/全屏档位。
8. **空态 hero + 三态列表**（加载/失败可重试/真没有）+ 回执落点规则。

### P1 — 第二阶段（明确有价值，但断了不致命）

1. **轨迹视图 + 详情面板**（诊断/复盘用，`/trajectory` 已就绪）。
2. **git 变更页 + diff 页 + 分支芯片**（看改动；不看不影响主流程）。
3. **任务面板**（会话头菜单 + 侧栏底部段 + 轮询）。
4. **待发队列面板的编辑/切档**（首版可先只显示条数 + 删除；编辑是 P1）。
5. **模型提供方明细**（草稿态、测连通、密钥只写不读）——如果 P0 的模型页只做「选当前模型」，
   提供方 CRUD 可以放这里。
6. **fork/分支（行菜单 + 消息动作行）**（P0 可只留动作按钮但置灰？不——按「不摆假入口」的纪律，
   要么做要么不摆；建议 P1 做全）。
7. **文件按名全量搜索 + 从搜索跳转**（`/refs`）。
8. **`/watch` 增量刷新**（首版可用「tool 事件触发探针」+ 手动刷新兜住）。
9. **插件设置行**（`/plugin-ui`，无插件时整块不画）。
10. **终端：管道档**（整行 send + 输出回显 + 清屏 + 中断 + 重启）。

### P2 — 可延后（低频 / 边缘 / 成本高收益低）

1. **终端 PTY 档**：按键转发全表、鼠标上报、整屏重绘、ANSI 全色/宽字符（`page.js:5940-6460`，约 500 行）。
   建议：第二阶段末用 `xterm.js` 重写，而不是逐行移植（会引入一个新依赖，但比维护自写 ANSI 便宜；
   引依赖前先过 CSP 与「零外部请求」两条红线）。
2. **引导页**（只是兜底页；可用一个空面板或自动打开文件页替代）。
3. **「用其他应用打开」+ 应用清单**（`/apps`、`/open-external`）——macOS 专属。
4. **死工作区收拢、移除登记**（侧栏边缘态）。
5. **计划模式芯片、目标模式 UI 细节、团队/子代理/workflow 过程行**（低频事件；但**不画**的规则要保留，
   否则露原始 type）。
6. **dock 键盘可达性全量**（roving tabindex、Delete 关标签）——无障碍加分项，不是阻塞项。
7. **dock 多面板拆分树 / 浮窗 / 拖拽放置**（现状也没做，spec 三态表里记着）。

---

## 9. 迁移默认范围建议

**建议的首版（v1）范围 = P0 全部 + P1 的 1/2/3/6/10 项**，并以「三条不变式」为验收线：

1. **行为不变式**：`/events` 的每一条事件都仍有确定的呈现（画 or 显式不画），`event-render-coverage` 的等价闸
   必须在 React 版存在（这是唯一能防「新事件类型露原始 type」的机制）。
2. **契约不变式**：60 个「方法+路径」组合（54 个唯一路径）一个不少、一个不多；`check:web-endpoints` 的扫描面同 commit 改到新源码，
   并保留「P2 动态调用计数 + P3 扫描面下限」两道自证（否则闸会静默恒绿）。
3. **视觉不变式**：`page.css` 的 586 个变量**逐字搬**（改名只允许 `--daluo-*` 前缀不动），
   `theme-tokens` 的快照比对继续绿；`--ui-scale`/`--ui-vw`/`--ui-vh`/`--dock-w`/`--daluo-chat-content-width`
   这 5 个 JS↔CSS 接缝保持同名同义。

**实施顺序（把风险前置）**：

| 步 | 动作 | 为什么这个顺序 |
|---|---|---|
| 0 | 与刚落盘的 `spec/plugin-page.md` 对齐：确认「页面脚本」在 Vite 产物下指谁、插件脚本（`/ui.js` 之前）与 React bundle 的加载顺序、`/plugin-assets` 素材面是否要挂进同一套静态服务 | 否则 `/` 的注入点、CSP 与静态面会二次返工（§7.8）；**接口本身不用改**（该 spec 演进 §2 已声明与框架无关） |
| 1 | 把 41 个 `*-core` 纯函数区段**原样抽成 TS 模块**（不改行为），判据改为直接 import | 先保住最有价值的 40+ 条行为判据，再动渲染层；这一步不碰 UI，风险最低 |
| 2 | 搭 `packages/web`（Vite + React 19，依赖已在 `packages/cli`）+ 打通 `/` 的产物服务与 CSP/no-store | 先证明「能发得出去、能加载」，再写界面 |
| 3 | 搬 token 层与布局骨架（三列 + 侧栏 + composer + 右栏空壳），跑通主题/缩放/字号三件 | 视觉基本盘先立，后面所有组件才有地方落 |
| 4 | 对话流 + `/events`（含乐观节点、折叠、导航条、工具卡、Markdown） | 最高频、判据最密的一块 |
| 5 | composer 全链路 + 审批条 + 队列 | 与 4 同属「一次会话」闭环 |
| 6 | 侧栏列表 + 设置面板（通用/模型）+ 右栏 files/preview | 补齐 P0 |
| 7 | P1：轨迹、git、任务、终端管道档、`/watch`、插件行 | |
| 8 | 判据收口：删掉/重写不适用的源码文本判据（判据 2、3+4、`check:templates`、`brand-mark` 的反引号禁令），每一条都要在 commit message 里写「为什么退役 + 用什么等价判据替代」 | 本仓纪律：闸要么红过、要么显式退役，不许留着假绿 |

**明确不建议在 v1 做的**：自写终端 ANSI 全量移植、dock 多面板拆分、i18n、URL 路由、移动端布局。

**一句话**：先抽纯函数、再换渲染层、最后收判据；**别先写组件**——这个仓库的质量线全在判据里，
判据一乱，重建就会变成「看起来像、功能少一半」。
