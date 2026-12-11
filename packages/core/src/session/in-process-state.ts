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
 * 基线 **35 条**（2026-11-25 按本表**实际条目数**重算——这次又漂过：注释停在 32，实际 34，`T-01` 加 `web_search` 的探测缓存时才发现；判据不认这个数，它是纯散文，所以历史上有过漂
 * ——2026-10-15 那次实测 27 条时本行还写着「26 条」，2026-10-22 又实测到本行写着 29、实际 30 条，本刀入册后 31）。历史：
 * 2026-10-10 实测 19 条；2026-10-12 `G3-13` 的按键串行链入册；2026-10-15 TUI 刀2/刀6 的 markdown 渲染
 * 缓存入册；2026-10-20 TUI 刀70 的两级行缓存入册；2026-10-22 read-first 凭据按会话存活（`file-gate.ts`
 * 的 `会话文件态表`）入册；2026-11-10 `G4-21` 的 `项目根缓存`（`project-paths.ts`）入册；
 * 2026-11-14 issue #14 的写入闸入册（`event-log.ts` 自己的 `WeakMap`）；
 * 2026-11-14 issue #27 把它换成**按路径分键**、复用 `keyed-serial.ts` 的 `链` ⇒ 那条独立绑定删掉，
 * 条目数回到 32（同一条状态不该在表里出现两次：闸只剩 `链` 一个落点）。
 * 判定口径见 `spec/in-process-state.md` 决策 3：
 * **模块级**（行首零缩进）的 `let`，或被同文件改写的 `Map`/`Set`/数组 —— 不可变常量查表**不算**
 * （它们不是状态）。类 / 实例字段不在本表射程（见 spec「边界」）。
 */
export const IN_PROCESS_STATE: readonly InProcessStateEntry[] = [
  {
    file: 'packages/core/src/skill/hooks.ts',
    symbol: '钩子表',
    kind: 'seam',
    why: '内置技能的代码钩子表（`spec/skill-hooks.md`）：随包发布的**静态配置**，不是会话真相；'
      + '测试会临时注册/删除条目以钉住参数分支与来源隔离，进程死即灭、无需冷恢复。',
  },
  {
    file: 'packages/core/src/agent/file-gate.ts',
    symbol: '会话文件态表',
    kind: 'registry',
    why: '会话级文件门凭据（readSet 的「读过」+ fileState 的 mtime）。进程死即灭，且它可**由日志重建**：'
      + '日志里每一次读文件的工具调用都在，重开一份会话就会重读一遍——所以它不是会话真相，只是省掉重复读的缓存。'
      + '上限 64 个会话（插入序淘汰），被淘汰的会话下次改文件时要求重读（保守侧）。',
  },
  {
    file: 'packages/core/src/agent/tools/bash.ts',
    symbol: '已告知快照问题',
    kind: 'registry',
    why: '「这个 workspace 已经说过一次『本会话没有 shell 快照』」的进程内集合（`S-01`）：rc 坏掉时避免每条命令'
      + '都在 stderr 重复一句。进程死即灭、不进日志；重启后重新告知一次是**有意**的。',
  },
  {
    file: 'packages/core/src/agent/repl-session.ts',
    symbol: '表',
    kind: 'cache',
    why: 'REPL 的会话级 vm 变量（`R-01`）：脚本 `state` 要跨**调用**存活，而每次 run 都是新注册表 ⇒ 只能进程内按会话 id 分。'
      + '有界淘汰（64，仿 `file-gate`）；进程死即灭、不进日志、不参与 fold——`--resume` 后变量必然丢失并由工具如实报错。',
  },
  {
    file: 'packages/core/src/agent/background-notice.ts',
    symbol: '已通知',
    kind: 'registry',
    why: '「这些后台任务的完成通知已经发过了」的进程内集合（`N-01`）：同一件事只说一次，避免每轮都重复一条。'
      + '进程死即灭、不进日志——后台任务本身也是进程内运行态，重启后旧任务本就没了。',
  },
  {
    file: 'packages/core/src/agent/tools/shell-snapshot.ts',
    symbol: '已失败',
    kind: 'registry',
    why: '「这个 workspace 的快照生成失败过」的进程内记忆，只用来**别让每条 bash 命令都白等一次 rc 超时**（`S-01`）。'
      + '进程死即灭、不进日志；重启后重新试一次是**有意**的（改了 rc 就该重新生效）。',
  },
  {
    file: 'packages/core/src/agent/tools/web-search.ts',
    symbol: '不可用端点',
    kind: 'registry',
    why: '「这个端点已确认没有搜索能力（404）」的进程内记忆，只用来**别重复白打一次网络**（`T-01`）。'
      + '进程死即灭、不进日志、不参与 fold；重启后重新探测一次是**有意**的（换 build / 换服务端）。',
  },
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
    file: 'packages/core/src/agent/interface-requests.ts',
    symbol: '交付单例',
    kind: 'registry',
    why: '「交付文件」流的进程级扇出（`T-02`）：工具发一条请求、宿主 UI 收到就预览/下载。'
      + '与 `打开文件` 分开是因为语义不同（定位 vs 拿走产物）；同样是过程态——「交付过」这件事由工具的 tool/result 落日志。',
  },
  {
    file: 'packages/core/src/agent/interface-requests.ts',
    symbol: '单例',
    kind: 'singleton',
    why: '惰性单例的界面请求流（issue #89）：只把「模型请求界面打开文件」扇出给宿主 UI（Web `/live` / TUI 预览面），'
      + '是过程态、进程死即灭、不进日志；「请求过展示」这件事由工具 `tool/result` 落日志。',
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
    file: 'packages/core/src/session/team-paths.ts',
    symbol: 'peersDirOverride',
    kind: 'seam',
    why: 'peer 基目录覆盖：只给测试隔离用；生产恒为 PEERS_DIR，不承载任何协作真相。',
  },
  {
    file: 'packages/core/src/session/project-paths.ts',
    symbol: '项目根缓存',
    kind: 'cache',
    why: 'cwd → 项目 canonical 根（`G4-21`）的记忆化：每次派生项目记忆/流程路径都要跑一次 `git rev-parse`，'
      + '而 `memory-grants` 会**逐个已授权项目**循环取路径。值是纯函数结果（同一 cwd 在进程存活期内根不变），'
      + '进程死即灭、可从 cwd 重建，不承载任何真相。',
  },
  {
    file: 'packages/core/src/agent/tools/atomic-write.ts',
    symbol: '探针',
    kind: 'seam',
    why: '`DALUO_FSYNC` 的观测注入缝（`U-31`）：判据要验「要不要 fsync 这个决定真的传到了写路径」，'
      + '而只验写完内容对不对**验不出来**（关掉 fsync 内容照样对，变异实测变绿）。与 `rgProbe` 同款。',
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
    file: 'packages/terminal/src/pty.ts',
    symbol: 'cached',
    kind: 'cache',
    why: 'PtyModule 惰性加载缓存：原生模块按需加载一次，进程内复用；丢失即重新加载。',
  },
  {
    file: 'packages/terminal/src/screen.ts',
    symbol: 'cachedCtor',
    kind: 'cache',
    why: 'xterm 构造器惰性加载缓存：同 pty 的豁免语义，纯加载优化、不承载会话真相。',
  },
    {
      file: 'packages/server/src/workspace-registry.ts',
      symbol: '写链',
      kind: 'registry',
      why: '同一注册表文件的进程内可重入写链（GitHub #146 复审）：只用于把同进程四条工作区写路由与自动登记串起来，进程死即灭；注册表真相仍在 workspaces.jsonl，不在内存里。',
    },
  {
    file: 'packages/server/src/server.ts',
    symbol: 'reservedLogNames',
    kind: 'registry',
    why: '本进程已发出的会话文件名去重表：只为让 newLogFile 不重名，进程死即灭、重启后自然重建。',
  },
  {
    file: 'packages/server/src/session-summaries.ts',
    symbol: '摘要快照们',
    kind: 'cache',
    why: '每个工作区一张会话列表快照（`G10-39`，spec/shared-snapshot.md）：**纯派生缓存** —— 条目新鲜度由源指纹（size:mtime:账本mtime）决定，指纹对不上就重折那一份；删掉整张表重算与逐轮重算等价（可丢弃），所以不进日志。',
  },
  {
    file: 'packages/core/src/workspace/keyed-serial.ts',
    symbol: '链',
    kind: 'registry',
    why: '按键串行的排队链（每个 key 上「最后一个任务的尾巴」，跑空即回收）：纯进程内调度状态，进程死即灭、重启后自然重建、不承载任何会话真相——它只决定「谁先谁后」，快照本身落在影子仓库。'
      + '2026-11-14（issue #27）起它也承载会话日志的写入闸（键是规范化文件路径），同一条理由适用。'
      + '同文件的重入标记 `已持有`（`AsyncLocalStorage`，记录当前异步上下文已持有哪些 key）是同一类调度态：'
      + '进程死即灭、不承载真相，且它只决定「内层就地跑还是排队」。',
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
  {
    file: 'packages/cli/src/tui/screen.ts',
    symbol: '条目缓存',
    kind: 'cache',
    why: 'TUI 单条消息的行缓存（spec/tui.md 刀70；`WeakMap<TuiEntry, …>`）：**纯展示层派生缓存** —— 删掉整张表只是下一帧重新折行，与任何会话真相无关。键是条目对象引用，条目一被换掉旧行就一起被回收（缓存正确的**前提**是 `entries` 不可变，那一侧由 `test/tui-body-cache.test.ts` 钉住）。',
  },
  {
    file: 'packages/cli/src/tui/screen.ts',
    symbol: '整块缓存',
    kind: 'cache',
    why: 'TUI 整段消息区的行缓存（spec/tui.md 刀70；`WeakMap<readonly TuiEntry[], …>`）：键是 `entries` 数组引用，所以**滚动**（只改 `scrollTop`/`follow`）能一次命中、不再全量重折行——这是「AI 输出时滚一下 353ms」那一刀的修法。同样是纯派生缓存：删掉只是回到每帧重算，不进日志。',
  },
  {
    file: 'packages/core/src/workspace/mutation-checkpoint.ts',
    symbol: '已打点轮',
    kind: 'cache',
    why: '轮起点快照的去重缓存（`spec/web-turn-changes.md` 演进节；键 = `会话#轮`）：一次推理里同一轮会跑很多批工具，'
      + '而轮起点只需要第一条。删掉它只是同轮多打几条 `#turn=` 快照（服务端取最早那条，结论不变）；'
      + '有界 2000，进程死即灭，可从「快照里的 `#turn=`」重建，不是会话真相。`重置回合起点记录()` 是判据用的清表口。',
  },
  {
    file: 'packages/cli/src/tui/screen.ts',
    symbol: '屏幕缓存统计',
    kind: 'note',
    why: '两级行缓存的命中计数器（spec/tui.md 刀70）：「缓存到底有没有生效」的唯一观测口，**不是读数面板的素材**（`/status` 不读它）。它只被 `npm test` 读、只增不减、进程死即归零，与任何会话真相无关；删掉它只是判据失去观测口。',
  },
]
