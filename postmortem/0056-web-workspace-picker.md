# 0056 — Web 对话页缺少工作区切换入口

> 冻结于 2026-12-08。GitHub #122：真实浏览器里服务端 `/workspaces` / `POST /workspace` 可用，
> 但产品页只在空态 EnvBar 或 Electron 标题栏提供入口；对话页侧栏没有可发现的工作区选择器。

## Executive summary

工作区能力停留在 API 与空态环境条，最常见的对话页没有入口。修复是在 Sidebar 品牌下新增
`WorkspacePicker`：点击按 `GET /workspaces` 加载登记列表，选择后 `POST /workspace` 切根并重载；
服务端 409/越界原话直接显示，成功前不刷新。桌面桥的目录选择仍保留为额外入口。

## Impact

- 影响面：所有浏览器用户；多工作区后端能力实际不可达。
- 严重度：中高（功能缺失，不是数据损坏）。用户只能手写 HTTP 或改配置。
- 未波及：服务端切根路由、会话分组、跨工作区点会话、桌面目录选择。

## Timeline

- 2026-12-07：GitHub #122 报告浏览器无工作区入口。 [证据: file packages/web/test/workspacePicker.test.ts:1]
- 2026-12-08：确认 EnvBar 只在 EmptyView 渲染，TitleBar 仅桌面桥。 [证据: file packages/web/src/components/EnvBar.tsx:28]
- 2026-12-08：新增 WorkspacePicker 并接入 Sidebar。 [证据: file packages/web/src/components/WorkspacePicker.tsx:1]
- 2026-12-08：SSR + 切换动作判据转绿；web 398/398，build 成功。 [证据: file packages/web/test/workspacePicker.test.ts:1]

## Root cause

**共因：能力接在低频入口，主路径没有发现面。** 工作区切换已在空态 EnvBar 和桌面标题栏实现，
但对话页（用户停留最久）只有分组展示；桌面桥条件又把入口进一步限制在 Electron。服务端 API 完整，
缺的是主界面的可发现入口。

为什么此前没抓到：决策 75 只验了空态环境条三选择器可点，没有要求对话页也有入口；
也没有测试浏览器（无桌面桥）下工作区切换是否可达。

## Guardrails added

- Sidebar 新增 WorkspacePicker，浏览器与桌面共用。
- 菜单列 `/workspaces` 登记项；当前/目录不存在/忙碌禁用。
- 切换成功才跳转，默认回 `/` 清旧 session；409/越界原话显示，失败时先收菜单避免被盖住、不跳转。
- EnvBar、桌面 TitleBar、Dock 的切根收尾也统一走 `回到首页()`；主入口 Picker 的默认 `reload` 直接绑定该函数，接线闸显式覆盖四处。App 里无引用的旧 openFolder 已删。
- `/workspaces` 加载失败经 `载入工作区()` 纯动作收菜单、清旧列表并返回原话；`WorkspacePickerView` 纯展示层真渲染常驻 alert；`切换并回首页()` 默认导航行为由注入 API + 假 location 钉住。
- 当前/目录不存在/忙碌禁用，点击守卫与 `disabled` 同一纯函数。
- SSR 判据钉住入口、菜单状态与 disabled；错误用菜单外 `role=alert` 常驻，外点/Escape 后仍可见。
- 动作判据钉住成功回首页、409/越界不跳转；源码接线闸钉住按钮 onClick、外点/Escape 与禁用守卫。
- `spec/web-ui.md` 决策 75 同步；TODO `U-79` 与本文留档。

## Lessons

1. **能力有 API 不等于产品可用**：主界面的发现面也是验收的一部分。
2. **入口不能只挂在空态或桌面桥**：浏览器主路径要独立成立。
3. **切换失败要原话可见且不刷新**：否则页面会看起来像成功了。
4. **判据要同时覆盖展示与动作**：SSR 钉入口，注入依赖钉 409/越界语义。
