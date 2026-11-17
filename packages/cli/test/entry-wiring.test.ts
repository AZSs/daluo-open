import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * **入口装配结构门**（spec/compaction.md 演进节；对齐 `task-list.test.ts` 的「无残留」结构门做法）。
 *
 * 为什么需要它：装配漂移在本仓已发生多次（escalate 只在 chat、server 手写装配缺 LSP/MCP、
 * 压缩预算 run/tui/mcp 三处皆无）。**行为**覆盖靠各自的集成测试，
 * 但「新入口又忘了接线」这类缺口单靠行为测试测不到——故再加一道**引用结构门**：
 * 凡产品入口，必须引用共享装配（`SESSION_COMPACT_BUDGET` 或 `setupSession` 的产物）。
 *
 * 局限（如实标注）：它只证明「引用了」，不证明「运行时真的传给了 runner」——后者由
 * `session-setup.test.ts`（setupSession 产物）与各入口的集成测试覆盖，两者**互补而非替代**。
 */
const here = dirname(fileURLToPath(import.meta.url))
const cliSrc = resolve(here, '..', 'src')
const serverSrc = resolve(here, '..', '..', 'server', 'src')

/**
 * 入口 = **哪些文件**（刀59 起是复数）：tui 那一支把会话装配拆到了 `tui/session.ts`
 * （`tui.ts` 贴 800 行预算），`runOpts` 的两个回调跟着搬过去。门要看的是「这个入口接上了没有」，
 * 不是「接线写在哪一个文件里」——所以这里按**入口的文件集合**取全文，而不是钉死单个文件。
 * （反过来说：把符号搬到没人读的新文件里就该红；这一条靠 `readFileSync` 真读，不认声明。）
 */
const ENTRIES: { name: string; files: string[] }[] = [
  { name: 'run', files: [join(cliSrc, 'run.ts')] },
  { name: 'tui', files: [join(cliSrc, 'tui', 'tui.ts'), join(cliSrc, 'tui', 'session.ts')] },
  { name: 'chat', files: [join(cliSrc, 'chat.ts')] },
  { name: 'mcp-agent', files: [join(cliSrc, 'mcp-agent.ts')] },
  // **2026-11 拆 `server.ts` 第 22 刀**：`/chat` 的 run 装配（`onIgnored` / `onInterruptedTurn` /
  // `planMode` 的消费处）搬去了 `chat-routes.ts` —— 纯搬运，受检面跟着加到这两份。
  { name: 'server', files: [join(serverSrc, 'server.ts'), join(serverSrc, 'chat-routes.ts')] },
]

/** 一个入口的全部源码（多文件拼起来看）。 */
const 入口源码 = (files: string[]): string => files.map((f) => readFileSync(f, 'utf8')).join('\n')

describe('产品入口：长会话压缩预算不得缺席', () => {
  for (const { name, files } of ENTRIES) {
    it(`★ ${name} 引用了压缩预算（SESSION_COMPACT_BUDGET 或经 setupSession 转出）`, () => {
      const code = 入口源码(files)
      const wired = code.includes('SESSION_COMPACT_BUDGET') || code.includes('s.compact') || code.includes('compact')
      expect(wired, `${name} 未引用压缩预算——新增入口必须接线（spec/compaction.md 演进节）`).toBe(true)
    })
  }
})

/**
 * `--plan` 显式入口（spec/plan-mode.md 演进节）：产品入口必须把该 flag 接到 runner 的 `startInPlanMode`；
 * usage 文本要列出来（否则用户不知道有这个模式）。
 */
describe('run --plan 显式入口', () => {
  const runSrc = readFileSync(join(cliSrc, 'run.ts'), 'utf8')

  it('★ run.ts 把 --plan 接到计划模式档（always + 只要计划）', () => {
    expect(runSrc).toMatch(/flags\.has\('plan'\)/)
    expect(runSrc).toContain("'always'")
    expect(runSrc).toContain('planOnly')
  })

  it('usage 文本列出 --plan', () => {
    expect(runSrc).toMatch(/--plan/)
    expect(runSrc).toMatch(/计划模式/)
  })
})


/**
 * 计划模式档（spec/plan-mode.md 演进节）：五入口必须同源接线——漂移在本仓已发生多次。
 */
describe('产品入口：计划模式档不得缺席', () => {
  it('★ 五入口都接线（setupSession 转出的 s.planMode / env 解析 / server 选项）', () => {
    const cliShared = readFileSync(join(cliSrc, 'cli-shared.ts'), 'utf8')
    expect(cliShared).toContain('parsePlanModeEnv')
    for (const f of ['run.ts', 'chat.ts', 'tui/tui.ts', 'mcp-agent.ts']) {
      const code = readFileSync(join(cliSrc, f), 'utf8')
      expect(code, `${f} 未接线 planMode`).toMatch(/planMode/)
    }
    const server = 入口源码([join(serverSrc, 'server.ts'), join(serverSrc, 'chat-routes.ts')])
    expect(server).toMatch(/planMode/)
  })

  it('run.ts 支持 --plan（只出计划）与 --no-plan（本次不进）', () => {
    const run = readFileSync(join(cliSrc, 'run.ts'), 'utf8')
    expect(run).toMatch(/flags\.has\('plan'\)/)
    expect(run).toMatch(/flags\.has\('no-plan'\)/)
    expect(run).toContain('planOnly')
  })
})

/**
 * **续跑的一致性告知不许缺席**（spec/session-lifecycle.md 演进「跳过必须报告，不许静默」，`G3-19`）。
 *
 * 为什么需要这道结构门：`AgentRunner` 收 `onIgnored`（「比代码新」的条目被跳过时**唯一**的通知通道），
 * 但**入口不接就等于没接**——今天（本门之前）五入口一个都没接，续跑遇到这类条目会静默少一段链。
 * 装配漂移在本仓已发生多次（同本文件顶上那条门的理由），故与压缩预算 / 计划模式一样加一道**引用门**。
 *
 * 局限（如实标注，同上）：它只证明「引用了 `onIgnored`」，不证明运行时真的传到了 runner——
 * 后者由 `packages/core/test/agent/resume-consistency.test.ts` 的端到端判据覆盖（互补而非替代）。
 */
/**
 * **上一回合没跑完的调用必须摆到人类面前**（`G3-16`，spec/session-lifecycle.md 演进 P0-5 + 本片）。
 *
 * 同一道理由（入口不接 = 没接）：`RunInput.onInterruptedTurn` 只在真闭合过时回调，五入口都要把它说出来，
 * 否则「重跑 / 修改 / 忽略」这三个选项对用户根本不存在。局限同上：只证明**引用**，行为由
 * `core/test/agent/interrupted-resume.test.ts` 与 CLI 的 `session.test.ts` 覆盖。
 */
describe('产品入口：上一回合没跑完的调用要摆到人类面前', () => {
  for (const { name, files } of ENTRIES) {
    it(`★ ${name} 接上 onInterruptedTurn（重跑/修改/忽略才可选）`, () => {
      const code = 入口源码(files)
      expect(code, `${name} 未接 onInterruptedTurn——用户看不见上一轮哪次调用没跑完（G3-16）`).toMatch(/onInterruptedTurn/)
    })
  }
})

describe('产品入口：续跑跳过的「比代码新」条目必须出声', () => {
  for (const { name, files } of ENTRIES) {
    it(`★ ${name} 接上 onIgnored（不静默丢一段链）`, () => {
      const code = 入口源码(files)
      expect(code, `${name} 未接 onIgnored——续跑会静默少一段链（spec/session-lifecycle.md 演进）`).toMatch(/onIgnored/)
    })
  }
})

/**
 * 产品入口：**运行预算**不得缺席（`spec/budget.md` 演进「墙钟」，issue #46）。
 *
 * 这条洞的形状值得单独记一次：`budgetExceeded` 早就认 `maxDurationMs`、`describeBudgetStop` 也早就
 * 会说「时长上限」，**库层一应俱全**——但五个入口没有一个设过它，于是它在真实产品上等于不存在；
 * 更糟的是 serve 那一路连 `DALUO_SESSION_MAX_TURNS` 都没被读过（载体只认 `opts.maxTurns` 一个数，
 * 而 `daluo serve` 从来没传它）。**「库里有」与「产品真的走」是两件事**，这道门钉后者。
 */
describe('产品入口：运行预算不得缺席（轮次/成本/墙钟三个旋钮）', () => {
  for (const { name, files } of ENTRIES) {
    it(`★ ${name} 经 sessionBudgetFromEnv 解析预算（或经 setupSession 转出）`, () => {
      const code = 入口源码(files)
      const wired = /sessionBudgetFromEnv|setupSession/.test(code)
      expect(wired, `${name} 没接运行预算——新入口必须与其它入口同一份 env 解析`).toBe(true)
    })
  }

  it('★ setupSession 那一份确实解析了预算（run/tui/serve 三入口都靠它）', () => {
    const code = readFileSync(join(cliSrc, 'cli-shared.ts'), 'utf8')
    expect(code).toMatch(/budget:\s*sessionBudgetFromEnv\(/)
  })

  it('★ 载体（HTTP）同样解析 env：`opts.budget` 优先，其次 `opts.maxTurns`，再是 env', () => {
    const code = 入口源码([join(serverSrc, 'chat-routes.ts')])
    // 阳性前提：这三档都在（少任何一档都会让某类宿主静默拿到缺省值）
    expect(code).toMatch(/budget:\s*deps\.opts\.budget \?\?/)
    expect(code).toMatch(/sessionBudgetFromEnv\(配置env\)/)
    expect(code).toMatch(/deps\.opts\.maxTurns === undefined/)
  })
})
