# D-24 界面对齐 —— 交接文档（2026-11-28 21:20）

> 读者：接手这个任务的人（或下一轮的我）。
> 状态：**2026-11-28 22:40 已收尾**（见文末 §9）；下面的正文是交接时的原始现状，保留作历史。

## 0. 一句话现状

配色/气泡/工具行/系统纠正条/顶栏接线/建空会话/流式并块/中断态 都已入库并通过全量闸
（`npm run check` = 718 文件 / 8317 过 / 7 跳过 / 28 闸）。
**但**：中断态判定粒度错了（P1-1）、空会话失败不回滚（P1-2）、终止态事件未做、「思考中」盒子没修好、
76 处硬编码色未归一、最新版**还没重新打包安装**。

远端与本地：`origin/master` = `e8116cc7`。

## 1. 在库的提交（时间顺序）

| commit | 内容 |
|---|---|
| `a469b539` | 工具行合并摘要（`D-23`）：`toolSummary.ts` + 渲染判据 |
| `068e55e3` | 右栏「变更」→ 文档阅读器（方向头 + 逐文件折叠 + 懒加载 + 显示更多行，`[AC-59]`） |
| `1232dbc4` | 提交提议卡（命令摊开、**不替你提交**，`[AC-60]`） |
| `f8d746fd` | `--probe-dom` 探针（界面改动靠量不靠看） |
| `980cc526` | **UI 批量**：暖灰阶配色 / 用户气泡 / 工具行紧凑 / 系统纠正条 `[AC-61]` / 顶栏接线 `[AC-62]` / `POST /sessions` `[AC-63]` / 流式并块 `D-28` / 中断态 `[AC-64]` |
| `e8116cc7` | 对抗审查报告（`U-33`）+ **顺带吞进了**侧栏删按钮与红线 1500 的改动（见 §6 坑 4） |

## 2. 已完成且**有判据**的

- **系统纠正条 `[AC-61]`**：`web/src/systemNudge.ts`（前缀不在开头不算，防吞用户原话）+ 3 条判据。
- **顶栏 `[AC-62]`**：`TopBar.tsx` 的 `↗ 分享`（`/sessions/export` 下载）、`⋯ 更多`（命令面板）；
  **没给处理函数就不渲染**；3 条判据 + 红证 2/2（改无条件渲染 ⇒ 变红）。
- **`POST /sessions` `[AC-63]`**：`server/src/session-routes.ts`，用同一个 `newLogFile` + `ensureSession`，
  2 条**真起 server + 真 HTTP** 判据（真落盘一条 `session/created`、两次调用两个不同会话）。
- **路由计数**：102→103、106→107、103 三处，注释写明「+ 建空会话 1（`D-27`）」。
  对抗审查确认**不是**"跟着改数字"（三处断言同一 `h.routes.length`，唯一新端点对得上）。
- **文档阅读器 `[AC-59]`**：`web/src/dock.ts` 的 `切片diff`（5 条判据：默认 200 + 如实剩余 / 全展开剩余 0 / 不足不显示 / 空不是异常 / 上限可注入）。
- **工具行摘要 `[AC-57][AC-58]`**：`web/src/toolSummary.ts`（顺序固定、失败单标、未知归"其它"）。

## 3. **未完成**（按该修的顺序）

### P1-1 「中断态」判定粒度错了（**我引入的真错**）
- 现状：`ConversationView.tsx:71` `busy = sending || running` → `Thread.tsx:613 干活中={busy===true}` → `toolState.ts:15`。
- 反例（审查确认成立）：同一会话里**第一轮**留下悬挂 `tool/intent`（永远不回 result），**第二轮在跑时** `干活中=true`
  ⇒ 那条旧行显示「进行中」；第二轮结束又跳回「中断」。
- 正确做法：判定**每调用**——服务端下发「此刻在跑的 toolCallId 集合」，或给调用带 run 序号 + 终止水位。
- 判据缺口：`web/test/toolState.test.ts` 4 条**全是纯函数**，零渲染/接线判据。

### P1-2 `sendFromEmpty` 失败不回滚 ⇒ 留空会话 + 重试再建一个
- 位置：`web/src/App.tsx:354-366`。`createSession()` 成功即 `openSession()`；若 `sendPrompt()` 抛错，
  只 `setSendError/setRetry`，**不关掉那个标签**；点重试又走 `sendFromEmpty` ⇒ 再 `createSession()` ⇒ 第一个成孤儿（磁盘真有文件）。
- 修法：失败时回滚（关标签）**或**复用该会话重试（禁止再 `createSession`）；补 web 侧判据。

### 终止态 `run/aborted`（用户已选 A：只标终止、不续跑、不改写结局）
- **未做**。新增事件必须三步同时做（`check` 里 `vocabulary-freeze` 会拦）：
  1. `core/src/session/event/schema.ts` 加 literal + 联合成员；
  2. `core/test/session/event/vocabulary-freeze.test.ts` 冻结名单加一项（含"为什么过判据"的注释）；
  3. `spec/session-event.md` 演进节补一段。
- 写入点：`server/src/server.ts` 的关闭路径，遍历 `runningLogs`，为在跑会话 append 一条；失败不许卡死关闭。
- 崩溃场景写不了 ⇒ 只能靠"悬挂 intent + 无运行态"推断（即 P1-1 修好后的"中断"）。

### 「思考中」盒子（用户点名没修好）
- 位置：`Thread.tsx` `{busy ? <思考中 …/> : null}` —— 它**自己画成一个带边框的盒子**，运行时出现、结束消失 ⇒ 用户说的"分成几块，结束突然合并"。
- 我没修对：上一轮改的是 `liveText`（流式正文）那块，不是这个。
- 修法：改成正文内的**一行淡字**（无边框/无独立背景/无外边距），收尾时**原位**换成「已完成 · 用时 N 秒」（位置与高度都不跳）。

### 76 处硬编码色
- 「只改 7 个 token 全站生效」是**夸大**。审查点名：`styles/app-cards.css:428 #8a8f98`（冷灰）、
  `:435 #4f8cff`（冷蓝）、`styles/app-panels.css:113 #3fb950`（绿）。
- 暖化后这些更显眼。修法：归一到 token，或**如实改声称**。

### 重新打包安装
```bash
cd packages/web && npx vite build
cd ../.. && node --experimental-strip-types scripts/build-desktop.ts --pack
rm -rf "/Applications/大罗.app" && cp -R packages/desktop/release/大罗.app /Applications/
xattr -dr com.apple.quarantine "/Applications/大罗.app"
```
装完**让用户自己双击**（不要 pkill 用户进程）。

## 4. 用户已定的口径（不要再问）

1. 远程/多窗口等架构项见 `spec/web-desktop-shell.md` 演进节。
2. **基于 OpenClaudeDesktop 重做桌面端 ⇒ 否决**（`D-22`）：它把 Anthropic 闭源应用组件切出来重组，
   `app/src/generated` = 103MB/4651 文件；MIT 只覆盖作者胶水。**只取色值可以，取代码不行**。
3. **皮肤插件（dsh-skin）与启动动画插件（boot-animation）已从用户配置卸载**
   （备份 `~/.config/daluo/plugins.ts.bak.*`）；仓库里的 `packages/plugin-boot-animation` 仍在（可选包）。
4. **源码红线 1200 → 1500**（用户原话「代码行数量限制改成1500吧」），已入账 `scripts/source-budget.json` notes。
5. 侧栏「打开文件夹…」按钮**删掉**（环境条 EnvBar 里那个入口保留）。
6. 新会话发送后**要立刻出标签**（已用 `POST /sessions` 修好）。
7. 终止态：**选 A**（只标终止，不续跑，不改写结局）。
8. 用户**没装桌面端**，之前一直是我用 `--run` 起的开发实例 ⇒ **我重启就杀他的活**。
   纪律：改完只构建，重启前先问；不要 pkill 用户进程。

## 5. 怎么验（本仓特有）

```bash
npm run check                              # typecheck + 28 闸 + 全量 vitest（约 2 分钟）
cd packages/web && npx vite build          # 改前端必须重建，否则产物是旧的
cd ../.. && node --experimental-strip-types scripts/build-desktop.ts    # 把 web/dist 拷进 desktop dist
npm run desktop:smoke -- --shot --shot-tab=变更   # 截图到临时目录并打印路径
npm run desktop:smoke -- --shot --shot-tab=变更 --probe-dom   # 把 DOM/几何写临时文件
```

## 6. 坑清单（都真踩过，别重踩）

1. **桌面产物里的前端是构建时拷的**：只 `vite build` 不重建 desktop ⇒ 截图/窗口仍是旧界面。
2. **`persist:` 分区 HTTP 缓存跨进程存活**：改完前端仍拿旧 JS/CSS（`--shot` 下已 `clearCache`）。
3. **`--dump-dom` 不能用**：那是 Chromium 自己的开关，Electron 会吞掉（改用 `--probe-dom`）。
4. **并发写者会吞文件**：对抗审查进程与我同时提交 ⇒ 我的 `Sidebar.tsx`/`source-budget.json` 被它的
   `docs(adversarial)` 提交带走（内容没丢、归属串了）。**同一工作树只许一个写者**；提交前先看 `git status`。
5. **模板字符串里写反引号**会提前闭合（踩过两次）。
6. **源码预算闸**：`server.ts` 超 2 行就红；治本是拆文件，次选是账本里显式入账。
7. **`ELECTRON_RUN_AS_NODE=1`** 在 DSH 宿主 shell 里是设着的 ⇒ 从命令行起 Electron 会变纯 Node
   （`require('electron')` 失败）。用 `open "/Applications/大罗.app"` 或让用户双击。

## 7. 建议的下一轮顺序

1. **P1-1**（每调用判定 + 渲染判据）—— 真错，且会让"中断"在 UI 上反复跳。
2. **P1-2**（失败回滚 + web 判据）。
3. **「思考中」盒子**（用户点名的体感问题）。
4. **`run/aborted` 终止态**（三步走，含冻结名单与 spec）。
5. **76 处硬编码色归一**（或改声称）。
6. `--pack` + 装 `/Applications`。

## 8. 相关文档

- `.scratch/d-24-adversarial.md` —— 对抗报告全文（逐条：声称 → 攻击 → 成立/有缺陷/未核实）
- `spec/adversarial-log.json` —— `U-33` 条目（17 个 scope 文件）
- `spec/web-desktop-shell.md` —— `D-24` 演进节（含参照设计差距表、配色来源、真机截图证据）
- `TODO.md` —— `D-24` 行（状态与剩项）


## 9. 收尾结果（2026-11-28 22:40）

对抗审查 `U-33` 的 P1/P2 全部处理，逐项 commit：

| 项 | commit | 证据 |
|---|---|---|
| P1-1 中断态改**每调用**判定 | `086b2398` | `/running` 交付 `toolCallIds` + seq 水位；纯函数 7 + 真渲染 3 + 真 server 1；红证 2/2 |
| P1-2 空会话失败**复用**重试 | `149aa891` | 接线 4 条（`createSession` 计数仍为 1）；红证 1/1 |
| 「思考中」改一行淡字 | `ce0f7b54` | 5 条渲染+CSS 判据；红证 1/1 |
| `run/aborted` 终止态 | `710a2969` | 事件 + 冻结名单 48→49 + spec；真 server 关闭判据；红证 2/2 |
| 硬编码色归一 | `44338919` | 组件规则零 hex（4 条扫描判据）；红证 1/1 |
| 流式并块 + 进度行稳定（P2-2） | `65700ea8` | **真机 `--shot-run`：两态 y=271 / h=20 / gap=2**；21 条断言 |
| TODO 收尾 + 预算收紧 | `db69d9c7` | 758→748 / 1320→1318 / 1080→1079 |

`npm run check`：28 道闸 + 726 文件 / 8348 过 / 7 跳过 全绿。
桌面端已重新打包并安装到 `/Applications/大罗.app`（`rm -rf` 旧的 + `xattr` 去隔离；前端与
`packages/web/dist` 同步）。**没有重启用户的 app**——双击启动归用户。

**仍未做成 / 未核实**：
1. 空工作区启动时 `desktop:smoke` 会卡在取状态（既有路径，与本次改动无关，未定位根因）。截图
   改用「仓库工作区 + `?view=empty`」绕开；`--shot-run` 建的测试会话跑完按唯一口令自动删除。
2. 右栏 Environment 卡、`Commit changes` 按钮仍是未做（前者属重排、后者要新端点与审批语义）。
3. 图片里的观感（配色、间距）只由真机截图与几何断言背书，没有像素级回归闸。
