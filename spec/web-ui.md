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
6. **交付判据：UI 改动必须走完三步，并把原始输出贴进提交信息**——
   **重建 dist**（`npm run build`）→ **重启 serve** → **活体核验**（页面里查得到该功能的存在 +
   该端点真答）。**为什么写成硬判据**：2026-09-15 我连续两次在「代码 + 测试全绿」之后**没重建重启**，
   于是在跑的进程还是旧构建、用户点不到任何东西——**测试跑的是源码，用户看的是 `dist/run.js`，那是两份东西**，
   正是本 spec 反复强调的「两个视图不一致」，我按记性行事就踩了两次。

### 决策 4：主题做成**宿主侧接缝**（装一个主题不用改代码），但**不引入客户端插件体系**

dsh 的 `ui-theme` 是**客户端插件**：`ThemeTokens = Record<string,string>`（亮/暗两套 `ThemeTokenModes`）+
`register(definition) → dispose` 注册表（第三方主题走 alias 层，未知 id 抛）+ 设置命名空间持久化
（`settings.theme`）+ 它自己往设置面板**注入 UI 行**（`AppearanceRow`/`FontSizeRow`）——
见 `packages/client/ui-theme/src/client/index.ts:49-67,275-278`。

**我们借「主题=一张 token 表 + 可覆盖」这一半，不借客户端插件那一半**（`spec/web-desktop.md` 的
「明确不做」第 1 条 / `CLAUDE.md:3`）。落地形态：

- 页面**完全 token 化**（含暗色一套 `:root[data-theme="dark"]`），头部三态切换（跟随系统 / 亮 / 暗），
  偏好存浏览器 `localStorage`（写进用户配置是下一笔，**不顺手造半截配置面**）。
- **用户主题文件** `~/.config/daluo/theme.css`：server 读它、把 token 注入页面（放在自带样式**之后** ⇒ 用户优先）。
- **安全边界（本决策的实现要点）**：只接受 `^--[a-z0-9-]+$` 且值不含 `<` `>` `"` `\` 的声明，
  其余**一律丢弃并记录**（不静默）。为什么必须这么严：注入的是 HTML 里的 `<style>`，
  一个 `--x: </style><script>…` 就能**跳出 style 标签执行脚本**。判据把这条钉死：
  恶意主题文件里**合法那条照常生效、恶意那条进不来、页面里不得出现 `alert(1)`**。
- 文件不存在 / 全是非法声明 → **空注入**（fail-soft：主题是可选能力，不该拦住页面），但丢弃项要**可见**。

## Out of Scope（本片不做，附理由）

1. **纯前端工程化**（打包、类型、组件库）：本片是「最小可用」；真需要时另立，且不得引入客户端插件体系。
2. **多标签/多会话并排**：要设计布局，另片。
3. **离线/深色主题/字号**：呈现细节，等真有使用反馈。
