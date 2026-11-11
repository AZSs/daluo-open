# 0008 选了「完全放开」仍被 Guardian 拦死（review 变 error，没有人可问）

## Executive summary

用户真机截图：Web 会话权限档显示「完全放开」，agent 跑
`node .scratch/demo-long-context/demo.ts 2>&1 | head -60; echo "[exit ${PIPESTATUS[0]}]"`，
工具卡直接 `失败`，正文是「Guardian 需人工 review：执行本地 TypeScript 脚本可能产生未知副作用或泄露数据，
需人工确认脚本内容安全」。用户问「完全权限为什么还能被拦住呢」，并当场给出产品口径：
**「完全权限就是全部放行」**。真因是三层语义在 Web 上分叉：①「完全放开」只是 policy 的档位
（`danger-full`），Guardian 是 `tools/execute` 的外层 LLM 审查，与档位无关；②Web/serve 没有 TUI `/danger`
那样的绕过开关，`guardian` 恒挂；③Guardian 的 `review` 本意是「交给人看一眼」，但服务端从没接确认通道
⇒ 直接变成一条 error。修法：服务端把**会话档**接到 Guardian 的两个开关上——`danger-full` ⇒ 不审查；
低档 ⇒ 照审、`review` 走页面已有审批通道问人（允许才执行，拒绝/超时仍 error）。

## Impact

- 影响面：**所有在 Web 里把档位切到「完全放开」、任务又会触发 Guardian 审查的用户**。Guardian 审的是
  bash/edit/write/multiedit 四类工具，正常改代码的回合频繁命中；不是边角场景。
- 功能后果：用户以为「完全放开」= 全部放行，实际仍被一层看不见的 LLM 审查拦住；更糟的是被拦时
  **没有任何人能拍板**（review → error），模型只能自己绕路或宣告无法验证。用户的操作意图（授权执行）
  被静默改写为「拒绝」。
- 视觉后果：工具卡显示 `失败`，读者无法从 UI 判断是「命令真的错了」还是「被审查拦了」；用户开始怀疑
  「完全放开」这个开关是假的。
- 既有验收没抓到：Guardian 的服务端测试全部是 `guardian: false`（`answer.test.ts` / `permission-response.test.ts`
  的注释写着「Guardian 会再打一次 LLM，把响应序列搅乱」）——**恰好绕开了唯一会出事的组合**；
  TUI 侧有 `/danger` 与确认条判据，Web 侧没有任何一条「档位 ↔ Guardian」的断言。

## Timeline

- 2026-11-04 13:56：用户真机截图：档位「完全放开」，命令 `失败`，Guardian `review` 正文；用户问「完全权限为什么还能被拦住呢」，并定口径「完全权限就是全部放行」。 [证据缺失: 用户对话里的截图与提问（附件随会话，未入库）]
- 2026-11-04 14:00：定位「review 没有人可问就变 error」——`createGuardianListener` 的 `opts.confirm === undefined` 分支直接回 `Guardian 需人工 review`。 [证据: file packages/core/src/agent/guardian.ts:262]
- 2026-11-04 14:01：定位「Web 没有开关」：`daluo serve` 只传 `profile`/`planMode`，不传 `guardian`；服务端装配只给了 `guardianLlm`，既无 `guardianConfirm` 也无 `guardianEnabled`（修复前这段装配已被本次提交改写，历史行号不可引用）。 [证据缺失: 修复前的装配代码不在当前工作树里（被本次提交改写，旧行号不可引用）]
- 2026-11-04 14:02：服务端把「当前档」提成单一来源 `现档()`（`effectiveProfile ?? opts.profile ?? 'danger-full'`），policy 的 `getProfile` 与 Guardian 共用。 [证据: file packages/server/src/server.ts:347]
- 2026-11-04 14:02：接 `guardianEnabled: () => 现档() !== 'danger-full'`——「完全放开」= 不跑审查。 [证据: file packages/server/src/tool-assembly.ts:258]
- 2026-11-04 14:02：接 `guardianConfirm` → 页面审批通道（`opts.askUser` 优先，否则内建 `runningChannel.askUser`）：低档 review 时问人，允许才执行。 [证据: file packages/server/src/tool-assembly.ts:262]
- 2026-11-04 14:04：补 3 条服务端判据（真 HTTP `/chat` + 真事件日志 + mock LLM）：danger-full 审查 0 次且命令 done / workspace 审 1 次 + `/answer` 允许后 done / workspace 无人应答超时 ⇒ error 含 Guardian。 [证据: file packages/server/test/guardian-profile.test.ts:116]
- 2026-11-04 14:04：反向验证（规则必红过）：删 `guardianEnabled` ⇒ 60s 超时红；删 `guardianConfirm` ⇒ `waitForAsk 超时` 10.5s 红；还原后 3/3 绿。 [证据: file postmortem/logs/0008-guardian-profile-verify.txt:1]
- 2026-11-04 14:06：UI 文案与原型同步（确认框/档说明不再说「每条命令仍会先问你一次」，改成「不再跑 Guardian 审查（全部放行），风险自负」）；CDP 真机打开确认框核对文案。 [证据: file packages/web/src/components/Composer.tsx:357]

## Root cause

1. **同一个「放行」被拆成三个互不相认的层**：目录信任（`--trust`）、权限档（policy ask）、Guardian
   （执行前 LLM 审查）。Web 里用户能看到的只有「权限档」一枚 chip，它管不到后两层；「完全放开」
   这个名字又强暗示「全部放行」——**名字承诺了它没有实现的东西**。
2. **TUI 有的两条安全出口，Web 一条都没接**：TUI 的 `/danger`（绕过 Guardian）与 Guardian `review`
   确认条（问人）都只活在 TUI 装配；`serve`/`server` 装配既没传 `guardian: false` 也没传
   `guardianConfirm`，于是 `review` 在 Web 里退化成 error——**最坏的一种呈现：既没放行，也没问人**。
3. **测试的「方便」制造了盲区**：服务端所有需要控制 LLM 调用序列的用例都写 `guardian: false`，
   Guardian 在 HTTP 面上的真实装配从未被测过；`guardian` 顶层开关的存在让「谁来决定它开不开」这个问题
   一直没人回答，直到用户撞上。

## Guardrails added

- 服务端装配把**会话档**作为 Guardian 的唯一开关源：`现档()` 一处定义（policy `getProfile` 与
  `guardianEnabled` 共用），`danger-full` ⇒ 不审，低档 ⇒ 审。切档写 `policy/profile` 事件，
  下一轮生效——与 policy 的既有语义同一条时间轴。
- `guardianConfirm` 缺省接到页面审批通道：`review` 从「一条 error」变成「一张可作答的卡」；
  没有通道的嵌入方（headless）行为逐字不变（仍是 error，fail-safe 不破——现有超时用例证明拒绝路径）。
- 新增 `packages/server/test/guardian-profile.test.ts` 3 条真 HTTP 判据，并附**反向红样**（删任一行 ⇒ 红）；
  判据刻意不复用 `guardian: false`，把「HTTP 面上 Guardian 真挂着」变成默认前提。
- UI/原型/spec 同步：确认框与档说明如实写「不再跑 Guardian 审查（全部放行）」，删掉与事实不符的
  「每条命令仍会先问你一次」；`spec/permission-response.md` 新增本次演进节（含边界：并发档位取最后开跑者）。

## Lessons

- **开关的名字是承诺**：「完全放开」就必须是全部放行；名字与行为不符时，用户会先怀疑产品在骗他，
  再怀疑自己操作错——两种都比一个更长的说明文案贵。
- **「拦住」必须有人可问，否则等于拒绝**：任何 review/ask 类决策点，若在某个入口没有接确认通道，
  它在该入口的实际语义就是 deny。接空间与接语义要一起验，不能只验「函数挂上了」。
- **测试的便利写法会吃掉整个组合空间**：`guardian: false` 在单测里省了 mock 序列，却让「Guardian 在
  HTTP 面怎么开」长期无人验证。**省事的测试参数要记下它遮蔽了什么**；对安全开关，至少留一条按产品
  缺省装配跑的真 HTTP 判据。
- **两层安全设计必须回答「谁说了算」**：policy 与 Guardian 谁也不能替对方做决定，但产品上必须有一个
  用户可理解的唯一总开关；这次把「权限档」定为 Web 的总开关是产品决定，不是把两层合并——低档下
  Guardian 仍独立审（并新增可问人的通道）。
