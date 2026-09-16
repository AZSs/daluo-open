# Web UI（里程碑 3 的第一片）：能看见东西的最小页面

> 状态：**proposed（2026-09-15）**。用户 2026-09-15 指出「进度好慢」的根因正是这个：
> 前面四个里程碑（载体/SSE/workspace/分页）做完，浏览器里**什么都看不到**——`/` 只发一个写着
> 「还没有 Web UI」的占位页。本片把那个占位页换成一个**能用**的页面。
> 机制上的两条铁律：**不用 dsh 的客户端插件体系**（`spec/web-desktop.md` 明确不做第 1 条；
> `CLAUDE.md:3` 禁基座）、**不铺空壳**（`spec/roadmap.md:18`/`CLAUDE.md:12`）——
> 所以本页**只显示已经真的存在的东西**，每一样都在表里点名它靠哪个端点。

## Solution

### 决策 1：单文件、零构建、**零外部请求**

一个 HTML 壳 + 一个 JS 文件，都由 server 直接发（`uiHtml()` / `UI_JS`）——不引框架、不引 CDN、
不引外部字体。理由两条：①这是 loopback 载体，页面**没有任何理由**联网（用 CSP
`default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'` 兜住，
把「偷偷联网」变成不可能而不只是不该）；②不引构建链，就不存在「产物与源码不一致」。

### 决策 2：**渲染纪律**——一律 `textContent`，不拼 innerHTML

事件正文里有工具输出与文件内容（可能含 `<script>`）。所有渲染走 `document.createElement` +
`textContent`；**零 `innerHTML`**。这不是风格：那是唯一的 XSS 面。

### 决策 3：本片**只做已经能真跑的五件**（每件点名它的端点）

| 页面能力 | 靠什么 | 依据 |
|---|---|---|
| 会话列表（含标题/归档标记） | `GET /sessions` | M1-2/M1-3 |
| 选中会话 → **实时**看事件流 | `GET /events`（SSE，先重放再跟随） | M1-1b |
| 发一句话 → 看它跑 | `POST /chat`（先订阅再发，才能看到过程） | b3-server |
| **审批条**（`ask/requested` → 允许/拒绝） | `GET /events` + `POST /answer` | **M2-12** |
| 导出当前会话 | `GET /sessions/export`（逐字节真相） | **M2-13** |

**明确不做**（本片）：workspace 侧栏、会话 rename/fork UI、输入队列 UI、反馈按钮、轨迹视图、
文件树/预览、设置、模型切换。它们要么已有宿主面但 UI 该单独设计，要么本就是 M3 后续片——
**不占位、不放灰按钮**（空壳红线）。

## Testing Decisions

1. **真发页面**：`GET /` 带 cookie → 200 + `text/html` + CSP 头；无 cookie → 401。
2. **JS 面**：`GET /ui.js` → 200 + `application/javascript` + CSP；内容含三条关键接线
   （`/events`、`/answer`、`/sessions/export`）——**用断言钉住「页面真的接了这三个端点」**，
   而不是只看它长得像 UI。
3. **零外部引用**：HTML/JS 里不得出现 `http://`/`https://`/`//cdn` 之类外部地址
   （唯一允许的是同源相对路径）——CSP 之外的**静态**防线。
4. **无 innerHTML**：JS 源码里不出现 `innerHTML`（决策 2 的结构门）。
5. **真跑**（人工+脚本）：起服务 → 浏览器打开 → 能列会话、能发消息看到流、审批条能点、能导出。
   本片用**真实浏览器**验收（browser-use）——**不靠「它是个 HTML 所以应该能用」**。

## Out of Scope（本片不做，附理由）

1. **纯前端工程化**（打包、类型、组件库）：本片是「最小可用」；真需要时另立，且不得引入客户端插件体系。
2. **多标签/多会话并排**：要设计布局，另片。
3. **离线/深色主题/字号**：呈现细节，等真有使用反馈。
