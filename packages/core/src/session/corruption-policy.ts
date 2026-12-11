/**
 * 读真相的路径 × 损坏策略（`spec/corruption-policy.md`，`G3-38`）。
 *
 * 三原则①「**会话真相 = 事件日志**」（`CLAUDE.md:22`）⇒ 它的对偶义务是
 * 「**一条损坏的真相必须让使用者知道**」。原语层（`session/storage/jsonl.ts`）已经 fail loud 三态；
 * 但散在各处的**消费方**各写各的（有的抛、有的标字段、有的收列表、有的落账、有的**有意看不到**），
 * 今天**没有一处能枚举**「全仓有哪些读真相的路径、各自遇到损坏怎么办、使用者怎么知道」。
 *
 * 本表就是那些路径的**唯一声明处**。守卫在
 * `packages/core/test/session/corruption-policy.test.ts` —— 每次 `npm test` 都跑，**双向穷尽**
 * （检测器实测 ⇄ 本表）⇒ **新增一条读真相的路径而不登记 ⇒ 红**。
 *
 * ⚠️ 本文件不许出现任何「读入口名 + 左括号」的写法（检测器是文本级的，会把本文件自己也扫进来）。
 * 需要点名入口时写成裸名或反引号包起来的纯名字。
 */

/** 读入口闭集（检测器与注册表共用；顺序固定）。 */
export const READ_ENTRIES = [
  'loadEventsDetailed',
  'loadEvents',
  'readTailEvents',
  'EventLog.restore',
  'replayFile',
] as const

export type ReadEntry = (typeof READ_ENTRIES)[number]

/** 这条路径遇到损坏怎么办。 */
export type CorruptionPolicy =
  /** 损坏直接抛，由调用方/使用者接住。 */
  | 'fail-loud'
  /** 只容忍末行物理残行；中间行 / schema 非法 / 超版本头仍抛。 */
  | 'tolerate-last-line'
  /** **有意看不到**窗口外的损坏（省下全量扫描的开销）——如实声明，不假装。 */
  | 'windowed'
  /** 单个会话损坏不炸整表，但**收进列表供上层说出来**。 */
  | 'skip-and-say'

/** 使用者从哪知道（不许为空：静默必须是有据的）。 */
export type NoticeChannel =
  /** 异常本身。 */
  | 'throw'
  /** 回调 / 接缝（runner 的 `RunInput.onTruncated` → `EventLog.restore` 的 `onTruncated`）。 */
  | 'onTruncated'
  /** 结果对象的 `corrupt` 字段（+ 打印标记）。 */
  | 'corrupt-flag'
  /** 结果里的 `skipped[]`（调用方负责说出）。 */
  | 'skipped-list'
  /** 旁路账本 `.repairs`（`daluo log --repairs` / server 列表 `repaired: true` 可查）。 */
  | 'repairs-ledger'
  /** 窗口式的「有意看不到」——只承诺窗口内，不承诺整文件无损坏。 */
  | 'window'

export interface TruthReadPath {
  /** 相对仓根的第一方源码路径（`existsSync` 自证）。 */
  readonly file: string
  /** 该文件用到的读入口。 */
  readonly entry: ReadEntry
  /** 遇到损坏怎么办。 */
  readonly policy: CorruptionPolicy
  /** 使用者从哪知道。 */
  readonly notice: NoticeChannel
  /** 为什么这样定（要的是**声明**，不是沉默）。 */
  readonly why: string
}

/**
 * 第一方包读真相的全部路径（**39 条 / 39 文件**，2026-10-14 第 64 批 +`G8-16`；2026-10-13 实测，探针见
 * `.scratch/g3-38-2026-10-10/probe-truth-readers.mjs`；2026-10-16 TUI 刀16 +`cli/src/tui/tui.ts`，
 * 刀17b +`cli/src/tui/resume.ts`，刀17e +`cli/src/tui/compact.ts`，刀59 +`cli/src/tui/session.ts`
 * ——会话装配从 `tui.ts` 拆出去，那里的标题回读是一个新的读点，**拆文件不等于拆掉登记**；
 * 2026-10-23 TUI 刀93 +`cli/src/tui/feedback.ts`——`/feedback` 重开日志拿最新 seq 写一条元数据事件；
 * 2026-11-09 +`cli/src/log-tree.ts`——`daluo log --tree` 的因果树出口走全量读，与 `log.ts` 的尾部读
 * **损坏策略相反**，故拆文件各自登记（同日把本行的条数从过时的 28 校正为 30）。
 * 2026-11-11 源码预算刀（`server.ts` 3848 → 750）：17 处读点跟着路由体一起搬进 `chat-routes` /
 * `command-routes` / `events-routes` / `external-routes` / `input-routes` / `repo-routes` /
 * `session-routes` / `session-summaries` / `tool-assembly` / `turn-routes` 十个文件，逐条按新落点登记；
 * `server.ts` 自己已无读点 ⇒ 删掉那条幽灵（注册表是**双向**穷尽的，留着会红）。条数顺带从过时的 30 校正为 40。
 * 2026-11-14 issue #27（写入门按文件路径分键）：`command-routes` / `external-routes` / `goal-routes` /
 * `provider-routes` 四个写端点不再自己 `restore`（改由 `session-log.ts` 的 `withSessionLog` 在闸内领取）
 * ⇒ 那 4 条成了幽灵删掉，新增 `session-log.ts` 1 条，条数 **40 → 37**。**读点搬家不等于消失**：
 * 写在闸内的重开仍然是「读真相」，损坏策略照旧要声明。
 * 2026-11-19 `P0-5` +`agent/tools/session-read.ts`（按 seq 读回会话原文；末行残行容忍并说出）——条数 **37 → 38**。
 * 2026-11-19 `P1-l` +`cli/src/auth-stats.ts`（权限裁决统计扫会话日志；损坏进 skipped 并说出）——条数 **38 → 39**。
 *
 * 排序：按 `file` 字典序（与检测器输出同序，便于目视对账）。
 */
export const TRUTH_READ_PATHS: readonly TruthReadPath[] = [
  {
    file: 'packages/core/src/agent/partial-output.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '停止异步子代理时读**子会话**日志，只为「尽力交回部分产出」：末行残行由 restore 截断并落修复账（`daluo log --repairs` 可查）；中间行损坏/解析失败 ⇒ 这次读取返回失败，停止回执里点名「部分产出不可用」+原因（`agent/tools/agent-query.ts`），绝不让停止本身失败、也绝不静默。',
  },
  // eval harness（2026-11-05 起在 scripts/eval/）曾在此注册（EventLog.restore / tolerate-last-line /
  // onTruncated）：它搬出第一方包 src 后与其它仓级脚本同分类，不入本表（扫描面 = 第一方包，
  // spec/corruption-policy.md）；「末行残行 ⇒ 用例失败」的行为由 harness 判据自己钉。
  {
    file: 'packages/cli/src/auth-stats.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '`daluo auth stats`（P1-l）：扫最近 N 份会话日志做权限裁决统计——单份损坏/超版本头的日志**不假装读到**，进 `skipped[]` 并在输出里如实说「N 份读取失败已跳过」（JSON 档同样带 `skipped`）。统计是纯派生视图：少一份只是窗口变小，不编数。',
  },
  {
    file: 'packages/cli/src/acp.ts',
    entry: 'EventLog.restore',
    policy: 'fail-loud',
    notice: 'throw',
    why: 'ACP `session/load` 回放历史：读的是**编辑器正在恢复的那份会话真相**，损坏不能假装读到——`restore` 抛错被接住后回 JSON-RPC 错误（-32603，带原因），编辑器与用户当场看得见；不回放半截历史（那会让编辑器以为会话只有这么长）。',
  },
  {
    file: 'packages/cli/src/chat.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: '交互式会话入口：真正的还原在 runner 里，`RunInput.onTruncated` 那条接缝把末行残行写到终端。',
  },
  {
    file: 'packages/cli/src/subtask.ts',
    entry: 'EventLog.restore',
    policy: 'fail-loud',
    notice: 'throw',
    why: '`/subtask` 要先算出**最后一个自包含锚点**再 fork：源会话若已损坏，宁可当场拒绝（用户看到一条明确错误、主线不受影响），也不该复制一份残缺前缀当子任务——那会让子任务在一个不完整的历史上跑，而它自己看不出来。',
  },
  {
    file: 'packages/cli/src/log.ts',
    entry: 'readTailEvents',
    policy: 'windowed',
    notice: 'onTruncated',
    why: '只答「刚才发生了什么」：反向块读窗口，**窗口外**的损坏有意看不到（省下全量扫描）；窗口内的残行经 stderr ⚠ 说出。',
  },
  {
    file: 'packages/cli/src/log-tree.ts',
    entry: 'loadEvents',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: '`daluo log --tree` 的因果树出口（`spec/trace-tree.md`）：树要**全量**（一个 run 从它的 user 消息起到下一个真实 user 消息之前为止，裁掉头部就等于换了根）⇒ 末行物理残行容忍并经 stderr 说出，中间行损坏 / 超版本头仍抛（退出码 4）。**为什么单列一条**：与 `log.ts` 是同一命令的两种出口，但损坏策略相反（`windowed` vs 全量容忍）——注册表以文件为粒度，故拆文件而不是挑一个登记。',
  },
  {
    file: 'packages/cli/src/ls.ts',
    entry: 'replayFile',
    policy: 'skip-and-say',
    notice: 'corrupt-flag',
    why: '列会话：`throw` 类损坏标 `corrupt`、末行残行标本片新增的 `truncated`，两者都印在列表行上（`[corrupt]` / `[torn-tail]`）。',
  },
  {
    file: 'packages/server/src/server.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`/team/wake` 等非 `/chat` run 入口先读会话日志取请求档（GitHub #123 的 withSessionProfile）：末行残行容忍、修复动作落账，随后把同一档绑进本次异步上下文。',
  },
  {
    file: 'packages/cli/src/run.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '自动标题（`G3-41`）在 run 收尾**重开**一次会话日志读投影：末行残行容忍 + 落修复账（与 `session rename` 同款——真还原在 runner 里，这里只是为了判断「有没有标题事件」）。',
  },
  {
    file: 'packages/cli/src/queue.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '队列写命令（add/rm/steer）读会话日志做读改写：末行残行被容忍，修复动作落旁路账本（`daluo log --repairs` 可查）。',
  },
  {
    file: 'packages/cli/src/queue-view.ts',
    entry: 'replayFile',
    policy: 'tolerate-last-line',
    notice: 'corrupt-flag',
    why: '`queue ls` 的纯只读队列视图：replayFile 不截断残行、不写修复账；末行残行只回标志，壳在 stderr 如实提示，中间行损坏仍抛。',
  },
  {
    file: 'packages/cli/src/session.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`session rename/archive/fork` 读源会话：末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/cli/src/tui/compact.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: 'TUI 的 `/compact`（刀17e）重开一次会话日志写下 `compaction/summary` + 裁决留痕：末行残行容忍 + 落修复账；**不回告调用方**（同 `/model` 那条）⇒ 如实记 `repairs-ledger` 而非声称「无」。',
  },
  {
    file: 'packages/cli/src/tui/feedback.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: 'TUI 的 `/feedback`（刀93）写一条 log-only 元数据事件：先重开日志拿最新 seq。末行残行容忍 + 落修复账、不回告用户（同 `/compact` `/model` 那条）——这条命令的语义是「批一条」，残行不是它能修的事；写盘失败才该说出来（错误照原样进消息区）。',
  },
  {
    file: 'packages/cli/src/tui/resume.ts',
    entry: 'replayFile',
    policy: 'tolerate-last-line',
    notice: 'corrupt-flag',
    why: 'TUI 的 `/resume` 采纳时只读重放被切过去的会话（不是它自己的那份，不会改写）：末行物理残行容忍，本模块把它记进返回值的 `tornTail`，壳在换会话的回执里写明「末行是断的」；中间行损坏 / 超版本头仍抛 ⇒ 报「切换会话失败」并**留在原会话**。',
  },
  {
    file: 'packages/cli/src/tui/session.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: 'TUI 的会话装配（刀59 从 `tui/tui.ts` 拆出）：续跑时**顺手读回标题**（刀17 的 `/rename` 投影）——末行残行容忍 + 落修复账；这份投影只用来填面板挂载那一刻的标题，真还原仍在 runner 里，故不回告调用方。',
  },
  {
    file: 'packages/cli/src/tui/tui.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: 'TUI 的 `/model`（刀16）重开一次会话日志写下 `session/model-changed`：末行残行容忍 + 落修复账。**这条读点只取 `sessionId` 与 `nextSeq`**，不回告调用方（同本仓 TUI 的 run 路径——它也没接 `RunInput.onTruncated`）⇒ 如实记 `repairs-ledger` 而非声称「无」。',
  },
  {
    file: 'packages/cli/src/usage.ts',
    entry: 'replayFile',
    policy: 'skip-and-say',
    notice: 'corrupt-flag',
    why: '用量表：`throw` 类损坏标 `corrupt`（整份账不可信）；末行残行标本片新增的 `truncated`（用量照算但让使用者知道漏了尾）。',
  },
  {
    file: 'packages/team/src/council-tools.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '议事席读所在会话日志当上下文：末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/core/src/agent/request-invariant.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '请求不变量比对：全新还原 + 纯投影（不读活跃内存态）；末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/core/src/agent/runner.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: 'run 的会话还原：把 `RunInput.onTruncated` 透传给还原入口（「不静默丢」的接缝本体，CLI 三条命令都挂在它上面）。',
  },
  {
    file: 'packages/core/src/agent/tools/session-read.ts',
    entry: 'loadEvents',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: '`session_read`（P0-5）：按 seq 读回会话原文供模型/人回查——**末行残行容忍并在结果里说出**（「末行残行已忽略（第 N 行）」）；中间行损坏 / schema 非法 / 超版本头仍抛 ⇒ 工具返回 error（这一次读不成，不假装读到、也不静默给半截）。',
  },
  {
    file: 'packages/core/src/agent/tools/workflow.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '主控读**子会话**日志做证据门核验：末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/core/src/session/event-log.ts',
    entry: 'loadEventsDetailed',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: '组合入口本体（**可变**）：容忍末行 + **物理截断** + 落账，并把信号经可选 `onTruncated` 回给调用方。',
  },
  {
    file: 'packages/core/src/session/lifecycle.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: 'fork / 分支摘要读源会话：末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/core/src/session/external-import.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '外部会话导入（`G3-06`）读**目标**会话做 resync：末行残行容忍 + 落修复账（源文件是外部格式，不走本仓读入口）。',
  },
  {
    file: 'packages/core/src/session/replay.ts',
    entry: 'loadEventsDetailed',
    policy: 'tolerate-last-line',
    notice: 'onTruncated',
    why: '**只读**重放组合点：把残行信号放进返回值 `truncated`（只报**不修**——与可变入口的关键分野）。',
  },
  {
    file: 'packages/core/src/session/revert.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '消息级回退读**源会话**（`G3-14`）：源在回退里是**只读**的（回退只 fork 前缀、不改源），末行残行容忍 + 落修复账。',
  },
  {
    file: 'packages/core/src/session/search-index.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '索引重建：读不到的会话进 `skipped`，不炸整次重建（指纹偏弱只会让索引落后，符合 C3）。',
  },
  {
    file: 'packages/core/src/session/search.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '会话检索：损坏文件进 `skipped`，调用方（`agent/tools/session-search.ts`）把它印成「跳过 N 个损坏会话」。',
  },
  {
    file: 'packages/core/src/session/lessons.ts',
    entry: 'loadEvents',
    policy: 'skip-and-say',
    notice: 'skipped-list',
    why: '教训挖掘（刀75 `/lessons`）：读不动的会话进 `scanned.sessionsSkipped`，面板抬头如实印「N 份读不动（已跳过）」——少扫几份不该让整次挖掘炸掉，但也不许静默变少。',
  },
  {
    file: 'packages/core/src/session/storage/jsonl.ts',
    entry: 'loadEventsDetailed',
    policy: 'fail-loud',
    notice: 'throw',
    why: '**原语本体**：中间行损坏 / 末行 schema 非法 / 超版本头一律抛；只容忍末行物理残行（并经信号说出）。',
  },
  {
    file: 'packages/server/src/chat-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`POST /chat` 建 run 前读一次会话日志（取会话标签与模型档）后把同一份交给 runner：末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/events-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`GET /page` 的分页快照重开会话日志（与 `daluo ls` 同款，读侧分页不该因末行残尾拒掉整个会话）；`GET /events` 是 SSE 跟随、不在本模块全量读。末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/input-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '输入面的 `/queue`（增/改/删/改道）与 `/command/stop` 读会话日志：写面（`POST /queue`）整段在**按路径分键的写入门**内 `withSessionLog`（issue #27），这里剩的是 `GET /queue` 的只读投影（跑着就用本进程的活日志实例，缺省 messageInbox 读的是它的内存 fold 态）。末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/repo-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`/feedback` 往会话日志写一条反馈/撤回：跑着就用本进程的活日志实例，否则重开读最新 seq。末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/session-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`/sessions` 族十条的读-判-写（顺序/锚点/分叉/改名/归档/标签/删除/导出/摘要）都重开会话日志：末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。三道闸（400 形状 / 404 没这个会话 / 409 正在跑）与搬出前逐字一致。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/session-log.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '服务端**全部**用户写入口（`/queue`、`/command`、`/session-profile`、`/goal`、`/plan-mode`、`/session-model`、`/feedback`、`/sessions/{rename,archive,labels}`、`/team/{claim,message}`）的唯一领取点（`withSessionLog`／`withLogLock`，issue #27）：在**按文件路径分键**的写入门内重开日志再读改写，所以读点从各路由文件收敛到了这里（末行残行容忍、`onTruncated: () => undefined`，修复动作仍落账）。**为什么单列一条**：读点搬家不等于读点消失——它现在住在中继件里。',
  },
  {
    file: 'packages/server/src/session-summaries.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '会话列表摘要的共享快照（`G10-39`）按根重派生时逐份读会话：末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。列表是派生，不该因半行让整份摘要不可用。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/team-panel.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '模块 13 的 `/team`（读投影）与 `/team/claim`（读-判-写：restore → TeamService 校验 revision → append）都重开会话日志：末行残行容忍、修复动作落账（与 `server.ts` 的 17 处同款 `onTruncated: () => undefined`，单响应面不带标记）。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/tool-assembly.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '`modelFor()` 取会话的模型真相（`session/model-changed`）时重开会话日志：末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。读点在工具装配里（会话模型决定跑哪一档），不在端点上。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
  {
    file: 'packages/server/src/turn-routes.ts',
    entry: 'EventLog.restore',
    policy: 'tolerate-last-line',
    notice: 'repairs-ledger',
    why: '回合与轨迹四条（`/trajectory` `/thread` `/turn-changes` `/turn-undo`）的快照读与撤销写：末行残行容忍、一律 `onTruncated: () => undefined`（单响应面不带标记），但修复动作**确实落账** ⇒ notice 记 `repairs-ledger` 而非「无」。轨迹是读侧派生，不该因半行整条不可用。**为什么单列一条**：路由体从 `server.ts` 拆到本模块（源码预算），读点跟着文件走——拆文件不等于拆掉登记。',
  },
]
