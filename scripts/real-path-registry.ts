/**
 * 「关键技术域 ⟺ 真跑测试」登记表（`TODO.md` 的 `P1-79`，闸在 `scripts/check-real-paths.ts`）。
 *
 * **为什么有这张表**：本仓的测试面很厚（500+ 测试文件、40+ 个 `tui-*`），但「厚」不等于
 * 「每个关键域都被真跑过」——一个域可以有一百条单测而**全部把外部实体 mock 掉**，
 * 那种覆盖在真实世界变脸时（真端点限流、真 bwrap 退出码变、真 pty 不吐帧）一条都不会红。
 * 已经有过实例：guardian 曾只有单测，`G10-22` 补的 `guardian-loop.test.ts` 注释里就写着
 * 「没有任何判据证明它在真装配、真 dispatch、真工具上真的拦得住」。
 *
 * 这张表要做的事只有一件：**每个域都必须表态**——要么给出真跑证据（文件 + 该文件里
 * 必须出现的真跑信号），要么承认「只能 mock」并写清挡住什么、什么时候能解。
 * 表里没有的域 = 闸红（双向穷尽）；有表没证据 = 闸红；证据文件里连信号都没有 = 闸红。
 *
 * **三条形态**（闭集）：
 *   · `真跑`：测试里真起进程 / 真读写文件系统 / 真 DB / 真网络，无条件跑；
 *   · `条件真跑`：真跑，但需要环境（真 key / Linux / node-pty 可用）。这类跳过点必须
 *     同时登记在 `scripts/blind-spot-registry.ts`（本仓的盲区闸管那半，这里只管「有真跑路径」）；
 *   · `只能mock`：确实没有真跑路径 ⇒ 必须写 `缺口`（挡住什么 + 触发条件），否则等于没表态。
 */

/** 关键域闭集。**加域必须同时在这里和下面的表里加**（闸做双向穷尽）。 */
export const 域闭集 = [
  'session-log',
  'compaction',
  'sandbox',
  'permission',
  'guardian',
  'llm',
  'tools',
  'search',
  'tui',
  'server',
] as const

export type 域名 = (typeof 域闭集)[number]

/** 真跑形态闭集。 */
export const 形态闭集 = ['真跑', '条件真跑', '只能mock'] as const

export type 真跑形态 = (typeof 形态闭集)[number]

export interface 域记载 {
  /** 必须是 `域闭集` 里的一员。 */
  域: 域名
  /** 必须是 `形态闭集` 里的一员。 */
  形态: 真跑形态
  /** 仓根相对路径：真跑证据所在的测试文件。 */
  证据: string
  /**
   * **真跑信号**：证据文件里必须出现的字符串（至少命中一个）。
   * 选那些「只有真跑才会出现」的：`bwrap`（真调内核沙箱）、`node-pty`（真起终端）、
   * `node:sqlite`（真建库）、`mkdtemp`（真落盘）—— 别选普通 import 名，那等于没约束。
   */
  信号: readonly string[]
  /** 这个文件真起 / 真读了什么（给人看，不许空）。 */
  真跑什么: string
  /** 只有 `只能mock` 才填：挡住什么 + 触发条件。其余形态填了也算空表态（措辞要准）。 */
  缺口?: { 挡住的: string; 触发条件: string }
}

export const 域们: readonly 域记载[] = [
  {
    域: 'session-log',
    形态: '真跑',
    证据: 'packages/core/test/session/event-log.test.ts',
    信号: ['mkdtemp'],
    真跑什么: '真在临时目录里建日志、追写、重读、跨进程锁 —— 不是内存里的假 EventLog',
  },
  {
    域: 'compaction',
    形态: '真跑',
    证据: 'packages/core/test/session/compaction.test.ts',
    信号: ['mkdtemp', 'foldSession'],
    真跑什么: '真事件序列跑 fold + 真落盘，压缩边界（保留轮数 / 影子 tool_call）在真日志上验',
  },
  {
    域: 'sandbox',
    形态: '条件真跑',
    证据: 'packages/core/test/agent/sandbox-bwrap-real.test.ts',
    信号: ['bwrap'],
    真跑什么: '真调 Linux bwrap 做内核级约束（只读 / 网络拒绝 / 路径逃逸），Linux-only',
  },
  {
    域: 'permission',
    形态: '真跑',
    证据: 'packages/core/test/agent/denial-loop-e2e.test.ts',
    信号: ['AgentRunner', 'createPolicy'],
    真跑什么: '真 AgentRunner + 真 policy 拒绝链（LLM 是 mock，但判定与熔断全是真装配）',
  },
  {
    域: 'guardian',
    形态: '真跑',
    证据: 'packages/core/test/agent/guardian-loop.test.ts',
    信号: ['assembleDecisionContext', 'tools/execute'],
    真跑什么: '真插件装配 + 真 dispatch：验「deny 之后工具确实没执行」（不是调 listener 的假闭环）',
  },
  {
    域: 'llm',
    形态: '条件真跑',
    证据: 'packages/core/test/llm/llm.smoke.test.ts',
    信号: ['DALUO_LLM_API_KEY'],
    真跑什么: '真端点往返（鉴权 / SSE 分块 / 真实错误体），由 `DALUO_LLM_API_KEY` 门控',
  },
  {
    域: 'tools',
    形态: '真跑',
    证据: 'packages/core/test/agent/tools/grep-glob.test.ts',
    信号: ['mkdtemp', 'execFileSync'],
    真跑什么: '真临时目录 + 真 spawn ripgrep（rg 缺席时真走内置遍历）—— 不是把 fs 打桩',
  },
  {
    域: 'search',
    形态: '真跑',
    证据: 'packages/core/test/search/derived-index.test.ts',
    信号: ['node:sqlite'],
    真跑什么: '真建 SQLite 库 + 真跑 FTS5 查询（派生索引可丢弃，但物理形态是真的）',
  },
  {
    域: 'tui',
    形态: '条件真跑',
    证据: 'packages/cli/test/tui-interactive-e2e.test.ts',
    信号: ['node-pty'],
    真跑什么: '真 pty 里起整棵 ink 树、真发按键、真取帧断言 —— 不是渲染函数的纯函数快照',
  },
  {
    域: 'server',
    形态: '真跑',
    证据: 'packages/server/test/live.test.ts',
    信号: ['createDaluoServer', 'AddressInfo'],
    真跑什么: '真 listen 一个端口 + 真 SSE 连接（帧从 socket 上取），验增量通道与日志分家',
  },
]

/** 表里登记的全部证据文件（夹具与判据共用）。 */
export function 证据文件们(表: readonly 域记载[] = 域们): string[] {
  return [...new Set(表.map((e) => e.证据))].sort()
}
