# D-24 批次对抗审查（commit `980cc526`）

审的对象是**声称**，不是描述。下面每条：声称 → 攻击 → 结论（成立 / 有缺陷 / 未核实）。

---

## P1（建议阻塞完成判定）

### P1-1 「中断态」用**会话级** busy 判定 ⇒ 历史轮的悬挂 intent 会复活成「进行中」

- **声称**（`[AC-64]`、`D-29`）：投影说 running 但这一轮没在跑 ⇒ 显示「中断」。
- **攻击**：`busy` 是**会话级**（`ConversationView.tsx:71 const busy = sending || running`），
  而它被原样传给**每一条**工具行：`Thread.tsx:613 干活中={busy === true}`，
  `Thread.tsx:127 const 态 = 显示态(call.state, 干活中)`。
  于是**同一会话里**：第一轮留下的悬挂 `tool/intent`（state=running，永无 result），
  在第二轮正在跑时 `干活中=true` ⇒ 它被显示成「进行中」，直到第二轮结束又跳回「中断」。
- **结论**：**有缺陷**。判定粒度错了——「这一条调用还在跑吗」是**每调用**的问题，
  而实现用的是**整个会话此刻有没有活**。
- **可复现**：对一个已有悬挂 intent 的会话再发一句话（新一轮跑起来），观察那条旧行状态在
  进行中/中断之间跳动。代码依据：`packages/web/src/toolState.ts:15` 只收一个 bool，
  `packages/web/src/components/Thread.tsx:127,613`。
- **判据缺口**：`packages/web/test/toolState.test.ts` 4 条全是**纯函数**，没有任何渲染/接线判据
  ——正是本仓记过的「纯函数判据管不到接线」。

### P1-2 `sendFromEmpty`：建会话成功但发送失败 ⇒ 留下空会话标签，重试**再建一个**

- **声称**（`D-27`）：先建会话、立刻开标签、再带 logFile 发送。
- **攻击**：`App.tsx:354-366`：

```
const 新会话 = await createSession()
openSession(新会话.logFile, …)        ← 标签已开
const result = await sendPrompt(…)     ← 这里可能抛
catch → setSendError + setRetry(…)     ← 回滚了吗？没有
```

  失败后：① 那个标签指向一个**只有 `session/created` 的空会话**（磁盘上真存在）；
  ② `setRetry` 让用户点重试 ⇒ 重试走的还是 `sendFromEmpty` ⇒ **又 createSession 一次**
  ⇒ 第一个空会话成为孤儿，侧栏里留下一条空记录。
- **结论**：**有缺陷**。缺「失败回滚」或「复用刚建的会话重试」二选一。
- **判据缺口**：本提交没有任何 web 侧针对该路径的判据（只有 server 的 `sessions-create.test.ts`）。

---

## P2（应修，不阻塞）

### P2-1 「只改 7 个 token，全站生效」是**夸大**

- **攻击**：`grep -roE "#[0-9a-fA-F]{6}" packages/web/src/styles/*.css | wc -l` ⇒ **76** 处硬编码色仍在，
  且包含冷灰与蓝色，例如 `app-cards.css:428 #8a8f98`、`app-cards.css:435 #4f8cff`、
  `app-panels.css:113 #3fb950`、`app-panels.css:115 #4c9aff`。
- **结论**：**有缺陷（措辞层面）**。暖灰阶**部分**生效：走 token 的组件变了，写死颜色的没变
  ——这正是「暖化后更显眼」的那种花屏。

### P2-2 `D-28`「不再自成一个 `.turn`」措辞不准，且突变只减弱

- **攻击**：`Thread.tsx:635` 仍是 `<div className={末块是助手 ? 'turn live-tail' : 'turn'}>`
  ——**元素依旧是独立的 `.turn`**，只是省掉了头像/名字与顶部间距。
- **结论**：**有缺陷（措辞）**：DOM 里那一块仍会出现/消失；用户实测仍看到分段（其截图红框）。
  真正的"不变形"要把它渲染进上一个 `.ai-body` 里，而不是并列一个 `.turn`。

### P2-3 `[AC-64]` 没有渲染判据 ⇒ 「中断」在真实 UI 里是否出现未验证

- 4 条判据都在 `toolState.test.ts`（纯函数）。没有任何一条断言「DOM 里出现『中断』文案」。
- **结论**：**未核实**（纯函数成立，接线未验）。

### P2-4 色值「取自参照实现 `--cds-gray-*`」无法在本仓自证

- 只能确认当前 CSS 里的值是 `#f6f6f4/#fcfcfb/#f3f3f0/#e1e0d9/#d2d1c7/#20201f/#52514e/#898781`；
  **来源**属外部事实，本仓无固定证据。
- **结论**：**未核实**（不是缺陷，但不该被当成可机验的声称）。

---

## 成立的（我试过推翻，没能推翻）

| 声称 | 攻击结果 |
|---|---|
| `[AC-61]` 前缀不在开头不算 | 成立。`systemNudge.ts` 用 `trimStart().startsWith('[system 纠正]')`；我 grep 全仓 `\[system …\]` 只有 `[system 纠正]` **一种**前缀，覆盖 plan-guard / completion-guard / denial-guard 三处；`trimStart` 会吃掉全角空格 U+3000。用户真提到该前缀但不在开头 ⇒ 不算（有判据）。 |
| `[AC-62]` 没给 handler 不渲染 | 成立。`TopBar.tsx` 是 `onMore === undefined ? null : …`；`topBarHandlers.test.ts` 3 条覆盖（含"只给一个不连带另一个"）。**真实点击**我未验（未核实 UI 层）。 |
| `[AC-63]` 服务端真落盘 | 成立。`sessions-create.test.ts` 真起 server + 真 HTTP，断言文件名形状、文件存在、恰一条 `session/created`（滤掉 `$daluoFormat` 头）、连调两次不同名。**并发**未测（见下）。 |
| 路由计数 102→103 / 106→107 三处 | **成立，不是"跟着改数字"**：三处都断言同一个 `h.routes.length`，各 +1，且注释分别写明「+ 建空会话 1（`D-27`）」，能对上唯一新端点 `POST /sessions`。 |
| `auth:'any'` 是否过宽 | **不构成本次缺陷**：`POST /sessions` 与既有写路由 `POST /sessions/fork`、`/sessions/rename` 用同一个 `auth:'any'`（`session-routes.ts:362,417`），是一致而非新引入的放宽；CSRF 面属既有设计（cookie 或 Bearer 任一）。 |

---

## 我没验的（如实列）

1. **真机 UI 行为**：顶栏两枚按钮点击后是否真的弹面板/下载、中断态是否真的显示出来 —— 我只有纯函数与 SSR 判据，没有在真窗口里点。
2. **跨进程并发**：`POST /sessions` 的两个并发请求（`newLogFile` 的去重集合是**进程内**的 `reservedLogNames`，跨进程靠 `existsSync`；同毫秒跨进程仍可能撞，撞了会由 `EventLog` 单写者校验暴露成 500 而不是静默共用）。
3. **暖灰阶的观感**：我只能证明 token 值与"有 76 处未归一"，不能判断视觉是否达标。
4. **`--probe-dom`**：**不在本提交**（属 `f8d746fd`）。现实现只写 `tagName.className` + 元素坐标到固定临时名 `daluo-dom.txt`，**不含任何用户内容**；但它是内建能力且会覆盖同名临时文件（P3 提示，非本批问题）。

---

## 判决

**这批不能算完成。** 七条声称里：成立 3 条（`[AC-61]`、`[AC-62]` 的结构性部分、`[AC-63]` 服务端部分 + 路由计数），
**有缺陷 2 条 P1 + 3 条 P2**，未核实 2 条。

### 最该先修的 3 条

1. **P1-1**：「进行中/中断」改成**每调用**判定（服务端下发在跑的 toolCallId 集合，或给每个调用带 run 序号 + 终止水位），而不是拿会话级 `busy` 顶替；并补一条**渲染判据**。
2. **P1-2**：`sendFromEmpty` 失败时**回滚**（关掉刚开的空会话标签）或**复用**该会话重试，不许再 `createSession()`；补一条 web 侧判据。
3. **P2-1 + P2-2**：把 76 处硬编码色归一到 token（或如实改声称成"部分生效"）；`live-tail` 真正渲染进上一个 `.ai-body`，并加一条渲染判据断言"运行中与结束后块数量一致"。
