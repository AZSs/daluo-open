/**
 * 进程内状态注册表（`spec/in-process-state.md`，`G3-36`）。
 *
 * `CLAUDE.md:34` 要求进程内运行态「**必须声明**『非会话真相，进程内可丢弃』」。本文件把这个「必须声明」
 * 收成**一处可枚举的注册表**：全仓**模块级可变绑定**逐条登记在此，由
 * `packages/core/test/session/in-process-state.test.ts` 每次 `npm test` 双向核对
 * （检测器实测 ⇄ 注册表），漏一条即红。
 *
 * 它**不是**会话真相的一部分，也不参与 `fold`/`snapshot`/`compaction` —— 恰恰相反，它登记的是那些
 * **不进日志**的进程内状态，以及每个之所以可以不进日志的理由。
 */

/** 一条已声明的进程内状态。 */
export interface InProcessStateEntry {
  /** 仓库相对路径（第一方包 `core` / `server` / `cli` / `protocol`）。 */
  readonly file: string
  /** 该文件里的模块级绑定名（检测器据此双向核对）。 */
  readonly symbol: string
  /** 形态：惰性单例 / 缓存 / 注入缝（测试隔离用）/ 末次注记 / 进程内注册表。 */
  readonly kind: 'singleton' | 'cache' | 'seam' | 'note' | 'registry'
  /** 为什么可以不入事件日志（`CLAUDE.md:34` 要求的「声明」内容）。 */
  readonly why: string
}

/**
 * 全仓模块级可变进程内状态（逐条声明豁免）。
 *
 * 基线 **26 条**（2026-10-15 按本表**实际条目数**重算；本行此前写「20 条」是陈旧数字——判据不认这个数，
 * 它是纯散文，所以漂了没人拦）。历史：2026-10-10 实测 19 条；2026-10-12 `G3-13` 的按键串行链入册；
 * 2026-10-15 TUI 刀2/刀6 的 markdown 渲染缓存入册。
 * 判定口径见 `spec/in-process-state.md` 决策 3：
 * **模块级**（行首零缩进）的 `let`，或被同文件改写的 `Map`/`Set`/数组 —— 不可变常量查表**不算**
 * （它们不是状态）。类 / 实例字段不在本表射程（见 spec「边界」）。
 */
export const IN_PROCESS_STATE: readonly InProcessStateEntry[] = [
  {
    file: 'packages/core/src/agent/async-agent.ts',
    symbol: 'singleton',
    kind: 'singleton',
    why: '惰性单例的 AsyncAgentRegistry：进程死即灭、不需冷恢复；成员产出本身落在各自会话日志里。',
  },
  {
    file: 'packages/core/src/agent/background.ts',
    symbol: 'singleton',
    kind: 'singleton',
    why: '惰性单例的 BackgroundRegistry（同 async-agent 的豁免语义）：重启后任务表为空，不影响任何会话真相。',
  },
  {
    file: 'packages/core/src/agent/command-stream.ts',
    symbol: '单例',
    kind: 'singleton',
    why: '惰性单例的命令流集（`G2-44`）：只装**过程**（哪条命令在跑、输出尾巴、停没停过），真相仍是 `tool/result` 事件；进程死即灭，重启后一条在跑的都记不住 —— 也不需要记得。',
  },
  {
    file: 'packages/core/src/agent/cache-break.ts',
    symbol: 'baselines',
    kind: 'cache',
    why: '上一次请求的指纹基线（缓存断裂归因用）：重启后第一次只建基线、不归因，代价已在 spec 里声明。',
  },
  {
    file: 'packages/core/src/perf/slow.ts',
    symbol: 'thresholdMs',
    kind: 'note',
    why: '慢操作探针的阈值（G8-31）：**诊断配置**，缺省 Infinity（不测）；进程死即灭，不影响任何会话真相。',
  },
  {
    file: 'packages/core/src/perf/slow.ts',
    symbol: 'sink',
    kind: 'note',
    why: '慢操作探针的记录出口（G8-31）：缺省 undefined = 不记；重启后由 --debug 重新装配。',
  },
  {
    file: 'packages/core/src/perf/slow.ts',
    symbol: 'logging',
    kind: 'note',
    why: '慢操作探针的**重入守卫**（G8-31）：只活在一次 sink 调用期间（try/finally 里复位），进程级瞬时标志。',
  },
  {
    file: 'packages/core/src/agent/env-scrub.ts',
    symbol: '授权放行源',
    kind: 'seam',
    why: '授权面注入缝：宿主接了授权面就用它，没接时退回环境变量逃生门（S-07 的既有口径）。',
  },
  {
    file: 'packages/core/src/agent/team/peer.ts',
    symbol: 'peersDirOverride',
    kind: 'seam',
    why: 'peer 基目录覆盖：只给测试隔离用；生产恒为 PEERS_DIR，不承载任何协作真相。',
  },
  {
    file: 'packages/core/src/agent/tools/grep-glob.ts',
    symbol: 'rgProbe',
    kind: 'seam',
    why: 'rg 可用性探针注入缝：让有 rg 的机器也能确定性走兜底路径（与 sandbox 的探针同款）。',
  },
  {
    file: 'packages/core/src/agent/tools/grep-glob.ts',
    symbol: 'globReCache',
    kind: 'cache',
    why: 'glob 模式 → RegExp 的编译缓存：纯函数结果，进程死即灭，可从入参重建。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'lastBwrapRoNote',
    kind: 'note',
    why: '最近一次 bwrap 只读档的注记：只作人话提示的来源，不是判定依据。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'probeFn',
    kind: 'seam',
    why: '沙箱可用性探针注入缝：装配期设定，让测试能确定性演练各后端组合。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'bwrapRun',
    kind: 'seam',
    why: 'bwrap 执行函数注入缝：只影响本进程怎么跑沙箱，不改变任何会话状态。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'shapeCache',
    kind: 'cache',
    why: '沙箱形状 → 计划推导缓存：纯推导结果，删掉即重算，不进 fold/snapshot。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'lastBwrapShapeDetail',
    kind: 'note',
    why: '最近一次形状探测的细节文案：只作诊断输出，不是判定依据。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'unshareRun',
    kind: 'seam',
    why: 'unshare 执行函数注入缝：同 bwrapRun，进程内执行选择、与会话真相无关。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'lastUnshareDetail',
    kind: 'note',
    why: '最近一次 unshare 探测的细节文案：只作诊断输出，不是判定依据。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'chainsOverride',
    kind: 'seam',
    why: '沙箱后端链覆盖注入缝：让「有沙箱后端」的行为在无后端的机器上也能被测到。',
  },
  {
    file: 'packages/core/src/agent/tools/sandbox.ts',
    symbol: 'cachedAvailability',
    kind: 'cache',
    why: '沙箱可用性探测结果缓存：同一形状只探一次；进程死即灭，重探代价可接受。',
  },
  {
    file: 'packages/core/src/terminal/pty.ts',
    symbol: 'cached',
    kind: 'cache',
    why: 'PtyModule 惰性加载缓存：原生模块按需加载一次，进程内复用；丢失即重新加载。',
  },
  {
    file: 'packages/core/src/terminal/screen.ts',
    symbol: 'cachedCtor',
    kind: 'cache',
    why: 'xterm 构造器惰性加载缓存：同 pty 的豁免语义，纯加载优化、不承载会话真相。',
  },
  {
    file: 'packages/server/src/server.ts',
    symbol: 'reservedLogNames',
    kind: 'registry',
    why: '本进程已发出的会话文件名去重表：只为让 newLogFile 不重名，进程死即灭、重启后自然重建。',
  },
  {
    file: 'packages/server/src/server.ts',
    symbol: '摘要快照们',
    kind: 'cache',
    why: '每个工作区一张会话列表快照（`G10-39`，spec/shared-snapshot.md）：**纯派生缓存** —— 条目新鲜度由源指纹（size:mtime:账本mtime）决定，指纹对不上就重折那一份；删掉整张表重算与逐轮重算等价（可丢弃），所以不进日志。',
  },
  {
    file: 'packages/core/src/workspace/keyed-serial.ts',
    symbol: '链',
    kind: 'registry',
    why: '按键串行的排队链（每个 key 上「最后一个任务的尾巴」，跑空即回收）：纯进程内调度状态，进程死即灭、重启后自然重建、不承载任何会话真相——它只决定「谁先谁后」，快照本身落在影子仓库。',
  },
  {
    file: 'packages/cli/src/tui/screen.ts',
    symbol: 'mdCache',
    kind: 'cache',
    why: 'TUI 的 markdown→ANSI 渲染缓存（spec/tui.md 刀2/刀6，容量上限 LRU）：**纯展示层派生缓存** —— 命中即用、淘汰即重渲染，删掉整张表只影响帧耗时，与任何会话真相无关，所以不进日志。',
  },
  {
    file: 'packages/cli/src/tui/file-index.ts',
    symbol: 'cache',
    kind: 'cache',
    why: 'TUI `@` 提及的工作区文件索引缓存（spec/tui.md 刀10；按 cwd 一份 promise）：**可从磁盘重建的派生数据** —— 真源是工作区本身（`git ls-files` / 目录遍历），缓存只省一次 IO，删掉只是下次敲 `@` 重新取一遍，与任何会话真相无关。',
  },
]
