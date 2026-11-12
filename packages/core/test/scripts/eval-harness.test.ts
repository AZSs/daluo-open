import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { 读用例集, type 用例 } from '../../../../scripts/eval/case.ts'
import { SSH执行器, 本地执行器, type 执行器 } from '../../../../scripts/eval/executor.ts'
import { 跑用例, 跑用例集, 跑起来了 } from '../../../../scripts/eval/harness.ts'
import { userConfigDir } from '../../src/session/user-config.ts'

/**
 * 评测 harness（`G8-16`，spec/eval-harness.md）。
 *
 * 两条最要紧的判据：①**内置用例集真跑得通**（回归基线）；②**断言真的会红** —— 断言写错、
 * 行为回归、脚本不够用，都必须让用例失败。没有第②条，harness 就是个橡皮图章。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
const 内置套件 = join(仓根, 'eval', 'suites', 'core')

const dirs: string[] = []
function 临时目录(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-eval-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 一条最小可跑用例（读一次文件、回一句）——测试在它上面逐条换断言。 */
function 基用例(over: Partial<用例> = {}): 用例 {
  return {
    name: '基用例',
    工作目录文件: { 'a.txt': 'AAA\n' },
    提示: '读 a.txt',
    工具: ['read_file'],
    脚本: [
      { 工具调用: [{ 名称: 'read_file', 参数: { path: 'a.txt' } }], usage: { prompt_tokens: 100, completion_tokens: 10 } },
      { 文本: 'a 是 AAA。', usage: { prompt_tokens: 120, completion_tokens: 8 } },
    ],
    断言: { 工具调用序列: ['read_file'], 工具结果数: 1, 末条文本含: ['AAA'] },
    ...over,
  } as 用例
}

describe('内置评测用例集（真跑会话）', () => {
  // 这条真跑内置套件，其中 03-boundary-deny 要用 bash 跑 `node -e` 打当前目录；Windows 的 `bash.exe`
  // 若是 WSL，里面没有 node ⇒ 断言「日志里出现工作目录真身」不成立。macOS/Linux 恒跑。
  it.skipIf(!有可用POSIX壳())(
    '★ 三条用例全过（回归基线：transcript + usage + 落盘文件 + 越界被拒）',
    async () => {
      const 报告 = await 跑用例集(内置套件)
      const 明细 = 报告.结果s.filter((r) => !r.ok).map((r) => `${r.name}：${r.失败.join('；')}`).join(' | ')
      expect(报告.结果s.length, '用例集不能空').toBeGreaterThanOrEqual(3)
      expect(报告.failed, `有失败用例：${明细}`).toBe(0)
      // usage 断言不是 0 值兜底：有账轮数与 usage 都真的从日志聚合出来了
      expect(报告.结果s.every((r) => r.usage.requests > 0 && r.usage.withUsage > 0)).toBe(true)
      expect(报告.结果s.every((r) => r.提示规模 > 0)).toBe(true)
    },
    30_000,
  )
})

describe('harness 自己：断言必须真会红', () => {
  it('★ 工具调用序列写错 ⇒ 失败（有序子序列语义：漏一个/次序颠倒都算错）', async () => {
    const r = await 跑用例(基用例({ 断言: { 工具调用序列: ['read_file', 'write_file'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('工具调用序列')
  })

  it('★ usage 断言写错 ⇒ 失败（管道对不上要能看出来）', async () => {
    const r = await 跑用例(基用例({ 断言: { usage: { requests: 3, promptTokens: 999 } } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('usage.requests')
    expect(r.失败.join('；')).toContain('usage.promptTokens')
  })

  it('★ 落盘文件断言写错 ⇒ 失败（「只写在回复里」不算干了活）', async () => {
    const r = await 跑用例(基用例({ 断言: { 文件: { 'a.txt': 'BBB\n' } } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('文件内容')
  })

  it('★ 脚本不够用（模型多跑一轮）⇒ 失败并出声', async () => {
    const r = await 跑用例(基用例({
      脚本: [{ 工具调用: [{ 名称: 'read_file', 参数: { path: 'a.txt' } }] }],
      断言: { 工具结果数: 1 },
    }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('脚本用完')
  })

  it('★ 提示规模超上界 ⇒ 失败（提示/工具面变胖要能被看见）', async () => {
    const r = await 跑用例(基用例({ 断言: { 提示规模上限: 1 } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('提示规模')
  })

  it('★ 「全文含」断言指一个日志里没有的东西 ⇒ 失败（该发生的没发生，不能被放过）', async () => {
    const r = await 跑用例(基用例({ 断言: { 全文含: ['这件-事-从没-发生-xyz'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('全文含')
  })

  it('★ 「全文不含」断言指一个日志里真有的东西 ⇒ 失败（没留下的痕迹要真没留下）', async () => {
    const r = await 跑用例(基用例({ 断言: { 全文不含: ['read_file'] } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('全文不含')
  })
})

/**
 * `断言.命令`（真模式的主判据）：验命令由 **harness 自己跑**，不经模型 ——
 * 「模型说测试通过了」不是证据，盘上的退出码才是。
 */
describe('验命令：任务自带的判据', () => {
  const 跑 = (运行: string, 退出码?: number): Promise<Awaited<ReturnType<typeof 跑用例>>> =>
    跑用例(基用例({ 断言: { 命令: [{ 运行, ...(退出码 !== undefined ? { 退出码 } : {}) }] } }))

  it('★ 退出码 0（缺省期望）⇒ 过', async () => {
    const r = await 跑('node -e "process.exit(0)"')
    expect(r.失败.join('；')).toBe('')
    expect(r.ok).toBe(true)
  })

  it('★ 退出码非 0 ⇒ 失败，并带出输出尾巴（「为什么不过」的唯一线索）', async () => {
    const r = await 跑('node -e "console.error(123);process.exit(3)"')
    expect(r.ok).toBe(false)
    const 失败 = r.失败.join('；')
    expect(失败).toContain('期望退出码 0')
    expect(失败).toContain('实际 3')
    // 输出尾巴要在：真模型失败时几乎全靠这几行定位
    expect(失败).toContain('123')
  })

  it('★ 期望退出码可以不是 0（字段真被读了，不是恒判 0）', async () => {
    const r = await 跑('node -e "console.error(123);process.exit(3)"', 3)
    expect(r.失败.join('；')).toBe('')
    expect(r.ok).toBe(true)
  })
})

/**
 * 两种模式的互斥校验。**这几条必须在发请求之前就红** —— 真模式下「没声明预算」的用例
 * 一旦跑起来就是开账单，校验漏了不会有人察觉，只会有人付钱。
 *
 * 判据是「假执行器**没被调用**」，不是「跑完报了错」：早先这组测试塞了一个 `*.invalid`
 * 的 baseUrl，红是红了，但红在 fetch 失败上 —— 真配了 key 的机器上那条会**真花钱**再红。
 * 现在执行器是个桩，`跑过: true` 就说明校验漏了、请求已经出去了。
 */
describe('模式互斥：脚本模式 vs 真模式', () => {
  const 桩 = (): { 执行器: 执行器; 状态: { 跑过: boolean; 收到的提示: string | undefined } } => {
    const 状态: { 跑过: boolean; 收到的提示: string | undefined } = { 跑过: false, 收到的提示: undefined }
    return {
      状态,
      执行器: {
        名称: '桩执行器',
        async 跑(_目录, 提示) {
          状态.跑过 = true
          状态.收到的提示 = 提示
          return { 退出码: 0, 输出: '' }
        },
      },
    }
  }

  it('★ 脚本模式缺「脚本」⇒ 失败并指路 --real', async () => {
    const r = await 跑用例({ ...基用例(), 脚本: undefined })
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('没有声明「脚本」')
    expect(r.失败.join('；')).toContain('--real')
  })

  it('★ 真模式下写「脚本」⇒ 失败，且执行器一次都没被调用', async () => {
    const { 执行器: e, 状态 } = 桩()
    const r = await 跑用例(基用例({ 预算: { 最多请求: 5 } }), { 执行器: e })
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('声明了「脚本」')
    expect(状态.跑过, '校验失败却已经 spawn 了 daluo —— 真实环境下这一刀已经在花钱').toBe(false)
  })

  it('★ 真模式没写「预算」⇒ 失败，且执行器一次都没被调用', async () => {
    const { 执行器: e, 状态 } = 桩()
    const r = await 跑用例({ ...基用例(), 脚本: undefined }, { 执行器: e })
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('必须声明「预算」')
    expect(状态.跑过).toBe(false)
  })

  it('★ 真模式写了「工具」⇒ 失败（真模式跑产品全套工具面，点名的选不出来，写了不生效）', async () => {
    const { 执行器: e, 状态 } = 桩()
    const r = await 跑用例({ ...基用例(), 脚本: undefined, 预算: { 最多请求: 5 } }, { 执行器: e })
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('全套产品工具面')
    expect(状态.跑过).toBe(false)
  })

  it('★ 脚本模式没点名「工具」⇒ 失败（装全套 = 在测用例没打算测的东西）', async () => {
    const r = await 跑用例(基用例({ 工具: [] }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('必须点名「工具」')
  })

  it('★ 脚本模式写了「预算」⇒ 失败（写了永不生效 = 本仓最危险的失败形态）', async () => {
    const r = await 跑用例(基用例({ 预算: { 最多请求: 5 } }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('永不生效')
  })

  it('★ 脚本模式写了「后续提示」⇒ 失败并指路 --real（续会话在脚本模式不生效）', async () => {
    const r = await 跑用例({ ...基用例(), 后续提示: ['继续'] })
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('后续提示')
    expect(r.失败.join('；')).toContain('--real')
  })
})

describe('harness 自己：装载与接缝', () => {
  it('★ 未知断言键 ⇒ 装载就报错（写了却不生效的断言是本模块最危险的失败形态）', () => {
    const 目录 = 临时目录()
    writeFileSync(join(目录, 'a.json'), JSON.stringify({ ...基用例(), 断言: { 末条文本包含: ['x'] } }), 'utf8')
    expect(() => 读用例集(目录)).toThrow(/不合规/)
  })

  it('★ 未知顶层键（比如把「断言」写成「断言组」）⇒ 同样装载报错', () => {
    const 目录 = 临时目录()
    const 坏 = { ...基用例(), 断言组: 基用例().断言 }
    writeFileSync(join(目录, 'b.json'), JSON.stringify(坏), 'utf8')
    expect(() => 读用例集(目录)).toThrow(/不合规/)
  })

  it('★ 点名不存在的工具 ⇒ 失败（名字打错不能静默变成「没调用」）', async () => {
    const r = await 跑用例(基用例({ 工具: ['read_file', 'no_such_tool'] }))
    expect(r.ok).toBe(false)
    expect(r.失败.join('；')).toContain('no_such_tool')
  })

  it('用例集目录为空 / 目录不存在 ⇒ fail loud（不能「零用例=全绿」）', () => {
    const 目录 = 临时目录()
    mkdirSync(join(目录, 'empty'))
    expect(() => 读用例集(join(目录, 'empty'))).toThrow(/没有 \*\.json/)
    expect(() => 读用例集(join(目录, 'nope'))).toThrow()
  })
})

/**
 * 「没跑起来」与「做不对」必须分得开 —— `G4-56` 第六轮真跑撞出来的现实故障。
 *
 * 2026-11-11：provider 余额耗尽（HTTP 402）。`daluo run` 起得来、日志也落了（`prompt/system` +
 * `context/injected` 都在，所以「注入面」读起来完全正常），但**一条 `message/assistant` 都没有**。
 * 断言于是逐条红，消融把它读成 `坏` / `漏召回` —— 一个「请求一次都没成功」的环境故障，
 * 记成了「模型做不对」，而报告看起来毫无异常。这组钉住两件事：
 * ①判据只认日志结构（有没有模型回复），不认退出码、不认 provider 的错误文案；
 * ②这个判断真的接到了 `跑用例` 的出口上（不是只写了个没人调的函数）。
 */
describe('没跑起来 ≠ 做不对（真跑实测的假读数）', () => {
  const 目录s: string[] = []
  afterEach(() => {
    for (const d of 目录s) rmSync(d, { recursive: true, force: true })
    目录s.length = 0
  })

  /** 真模式用例：[工具] 必须为空、[脚本] 必须缺、[预算] 必须有。 */
  const 真用例 = (): 用例 => ({ ...基用例(), 脚本: undefined, 工具: [], 预算: { 最多请求: 5 }, 断言: {} })

  const 假执行器 = (写日志?: (目录: string) => void): 执行器 => ({
    名称: '假执行器',
    跑: async (目录) => {
      写日志?.(目录)
      return { 退出码: 1, 输出: 'daluo: LLM request failed: HTTP 402 {"error":{"message":"Insufficient Balance"}}' }
    },
  })

  /** 铺一份真日志（字段照 `EventLog` 的：sessionId / seq / ts / type）。 */
  const 铺日志 = (目录: string, 事件s: readonly Record<string, unknown>[]): void => {
    mkdirSync(join(目录, '.daluo', 'sessions'), { recursive: true })
    const 行s = 事件s.map((e, i) => JSON.stringify({ sessionId: 's1', seq: i + 1, ts: '2026-11-11T00:00:00.000Z', ...e }))
    writeFileSync(join(目录, '.daluo', 'sessions', 's-1.jsonl'), ['{"$daluoFormat":1}', ...行s].join('\n') + '\n', 'utf8')
  }
  const 注入块 = { type: 'context/injected', content: '[context:memory]\n- k: v\n' }
  /** 往**已有**日志尾部追加事件（多轮：第二轮的 `daluo run --resume` 就是写回同一个文件）。 */
  const 追加日志 = (目录: string, 事件s: readonly Record<string, unknown>[]): void => {
    const 文件 = join(目录, '.daluo', 'sessions', 's-1.jsonl')
    const 旧 = readFileSync(文件, 'utf8')
    const 已有 = 旧.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('{"$daluoFormat"')).length
    const 行s = 事件s.map((e, i) => JSON.stringify({ sessionId: 's1', seq: 已有 + i + 1, ts: '2026-11-11T00:00:00.000Z', ...e }))
    writeFileSync(文件, 旧.replace(/\n?$/, '\n') + 行s.join('\n') + '\n', 'utf8')
  }

  it('判据只看「有没有模型回复」：只有工具调用的 assistant 也算答过', () => {
    expect(跑起来了([])).toBe(false)
    expect(跑起来了([{ type: 'session/created' }, { type: 'prompt/system' }, { type: 'context/injected' }])).toBe(false)
    expect(跑起来了([{ type: 'message/assistant' }])).toBe(true)
  })

  it('★ 日志全空（402 那种：注入块在、模型一条没回）⇒ 未执行，且把原始输出尾巴贴出来', async () => {
    const r = await 跑用例(真用例(), { 执行器: 假执行器() })
    expect(r.ok).toBe(false)
    expect(r.未执行).toBeDefined()
    expect(r.未执行).toContain('一条模型回复都没有')
    // 没有这条尾巴，看报告的人只能猜「模型笨还是余额没了」。
    expect(r.未执行).toContain('Insufficient Balance')
    expect(r.失败.join('；')).toContain('未执行')
  })

  it('★ 日志落了但只有 system / 注入块 ⇒ 仍是未执行（这种形态最像「跑过」）', async () => {
    const r = await 跑用例(真用例(), {
      执行器: 假执行器((目录) => 铺日志(目录, [{ type: 'prompt/system', content: 'sys' }, 注入块])),
    })
    expect(r.未执行).toBeDefined()
    // 注入读数照样读得到 —— 正因如此，「没跑起来」才不会自己露出来，必须单独判。
    expect(r.注入的记忆).toEqual(['k'])
  })

  it('有模型回复 ⇒ 不判未执行（做错就是做错，别拿环境当挡箭牌）', async () => {
    const r = await 跑用例(真用例(), {
      执行器: 假执行器((目录) => 铺日志(目录, [
        { type: 'message/assistant', content: [{ type: 'text', text: '我做不到' }] },
      ])),
    })
    expect(r.未执行).toBeUndefined()
  })

  it('脚本模式同一套判据（脚本一轮都不给 ⇒ 也没答过）', async () => {
    // 脚本模式的 runner 会抛「脚本用完」，因此只有失败、没有 assistant 事件。
    const r = await 跑用例({ ...基用例(), 脚本: [] })
    expect(r.ok).toBe(false)
    expect(r.未执行).toContain('一条模型回复都没有')
  })

  /**
   * 多轮（`用例.后续提示`）：真任务最常见的形态是「先说一句、过几轮再补一句」。
   * 它靠 `daluo run … --resume <会话文件>` 续同一个会话，而不是再开一条。
   */
  it('★ 多轮：第二轮续的是首轮那个会话文件，不是开一条新会话', async () => {
    const 调用s: { 提示: string; 续会话: string | undefined }[] = []
    const 执行器: 执行器 = {
      名称: '假执行器',
      跑: async (目录, 提示, o) => {
        调用s.push({ 提示, 续会话: o?.续会话 })
        // 续跑是往**同一个文件**追加（`daluo run --resume` 就是这样写的），不是重写一份。
        const 回复 = { type: 'message/assistant', content: [{ type: 'text', text: `第 ${调用s.length} 轮` }] }
        if (调用s.length === 1) 铺日志(目录, [回复])
        else 追加日志(目录, [回复])
        return { 退出码: 0, 输出: '' }
      },
    }
    const r = await 跑用例({ ...真用例(), 后续提示: ['继续'] }, { 执行器 })
    expect(r.ok, r.失败.join('；')).toBe(true)
    expect(调用s.map((c) => c.提示)).toEqual([真用例().提示, '继续'])
    expect(调用s[0]!.续会话, '首轮必须开新会话').toBeUndefined()
    // 会话文件名要是**首轮真跑出来的那个**（`找最新日志` 找到的），不是写死的。
    expect(调用s[1]!.续会话, '第二轮必须续首轮那个会话').toBe('s-1.jsonl')
  })

  it('★ 多轮：中途某一轮空转 ⇒ 未执行带轮次，且不再往下跑（别花钱演空戏）', async () => {
    let 第 = 0
    const 执行器: 执行器 = {
      名称: '假执行器',
      跑: async (目录, 提示) => {
        第 += 1
        if (第 === 1) {
          铺日志(目录, [{ type: 'message/assistant', content: [{ type: 'text', text: '好' }] }])
          return { 退出码: 0, 输出: '' }
        }
        // 第 2 轮：日志还在（第 1 轮的回复也在里面），但这一轮一条回复都没有 —— 402 那种形态。
        追加日志(目录, [注入块])
        return { 退出码: 1, 输出: 'daluo: LLM request failed: HTTP 402' }
      },
    }
    const r = await 跑用例({ ...真用例(), 后续提示: ['继续', '再来一句'] }, { 执行器 })
    // 末轮日志里仍有第 1 轮的 assistant ⇒ 事后现算会读成「跑起来了」，所以必须按轮记。
    expect(r.未执行, '中途空转必须算未执行').toContain('第 2/3 轮')
    expect(第, '第 2 轮空转后不该再跑第 3 轮').toBe(2)
  })

  /**
   * 用户配置隔离（真模式）：由**执行器**交出临时配置目录，只带凭证、**不带全局记忆**，跑完必清。
   *
   * 两笔实测账（2026-11-11）：①全局记忆在 `<配置目录>/memory.jsonl`，一进来注入面就混着与用例无关的
   * 条目，而 `不带记忆库` 只删项目那份 ⇒ 关组仍能用 `recall` 取回来；②`daluo run --trust` 往真实
   * `config.json` 追加 `trustedDirs`，实测本机已攒到 227 条、全是跑完就删的临时目录。
   */
  it('★ 本地执行器的配置隔离：只拷 config.json、不带全局记忆、清掉就没了', async () => {
    const 隔离 = await 本地执行器().隔离用户配置!()
    const 根 = 隔离.env.XDG_CONFIG_HOME
    expect(根, '必须给 XDG_CONFIG_HOME（产品的配置根旋钮就是它）').toBeTruthy()
    expect(根 === userConfigDir(), '不许直接用真实配置目录 —— 那就没隔离').toBe(false)
    // 配置副本的父目录要真建出来：`XDG_CONFIG_HOME` 指向不存在的目录时，产品拿到的是一份空配置。
    expect(existsSync(join(根 ?? '', 'daluo')), '`<根>/daluo` 要真建出来').toBe(true)
    // 有真配置才该有副本（「拷过去了」与「本来就没有」是两件事，不能用同一个断言糊过去）。
    const 本机有配置 = existsSync(join(userConfigDir(), 'config.json'))
    expect(existsSync(join(根 ?? '', 'daluo', 'config.json')), '凭证那份要跟过来').toBe(本机有配置)
    expect(existsSync(join(根 ?? '', 'daluo', 'memory.jsonl')), '全局记忆不许跟进来').toBe(false)
    await 隔离.清()
    expect(existsSync(根 ?? ''), '里面是凭证副本，跑完必须删').toBe(false)
  })

  /**
   * SSH 执行器**不许**实现隔离 —— 它会把 env 拼进远端命令行，本机的 `mkdtemp` 路径在远端不存在，
   * 真跑会因为读不到配置整批崩掉（第一版就是这样，自审时撤掉）。它自己的 trustedDirs 清理逻辑
   * 一直在（`本有配置`），这里的判据是「别再把本地路径塞进远端 env」。
   */
  it('★ SSH 执行器不实现隔离：本地路径不许被塞进远端 env', () => {
    const 远端 = SSH执行器({ 主机: 'nobody@example.invalid', 二进制: 'daluo', 环境文件: '/tmp/x' })
    expect(远端.隔离用户配置).toBeUndefined()
  })

  it('★ 隔离 env 由执行器给、由 harness 叠：实验条件不被挤掉，跑完（哪怕用例红）也必调清', async () => {
    let 见到的env: Record<string, string> | undefined
    let 清过 = 0
    const 执行器: 执行器 = {
      名称: '假执行器',
      隔离用户配置: async () => ({
        env: { XDG_CONFIG_HOME: '/tmp/假配置根' },
        清: async () => { 清过 += 1 },
      }),
      跑: async (目录, _提示, o) => {
        见到的env = o?.额外env
        铺日志(目录, [{ type: 'message/assistant', content: [{ type: 'text', text: '答完了' }] }])
        return { 退出码: 0, 输出: '' }
      },
    }
    // 断言故意写错 ⇒ 用例红；`清` 仍然必须发生（凭证不许因为判据红就留在盘上）。
    const r = await 跑用例({ ...真用例(), 断言: { 全文含: ['这句话不会出现'] } }, {
      执行器,
      额外env: { DALUO_AUTO_RECALL: '0' },
    })
    expect(r.ok, '断言写错必须红（否则这条判据测不到 finally）').toBe(false)
    expect(见到的env?.XDG_CONFIG_HOME, '执行器给的隔离 env 要下发').toBe('/tmp/假配置根')
    expect(见到的env?.DALUO_AUTO_RECALL, '调用方的实验条件不能被隔离挤掉').toBe('0')
    expect(清过, '跑完必须调清').toBe(1)
  })

  /**
   * 关组必须**没有记忆库**（2026-11-11 实测）：`DALUO_AUTO_RECALL=0` 只关自动注入，
   * `recall` 工具还开着，模型会自己把同一份记忆取回来照着做（`14` 的关组原话：
   * 「我是从跨会话记忆里取到的」）⇒ 那样的「关组」不是对照组，读数会被记成 `无`。
   */
  /**
   * 用例是**数据** —— 数据写错只会在装载或真跑时暴露，而真跑要花钱、要二十分钟。所以三个套件目录
   * 全部在闸里过一遍装载：字段名拼错 / real 用例忘了写预算 / real 用例没带「任务自带判据」，
   * 都在这儿红，而不是在账单之后。
   *
   * 最后那条是**口径**判据，不是风格洁癖：real 用例的价值就在「判据来自任务自己的测试」
   * （`断言.命令`）。只写「日志里含某句话」那种，是评测者自己发明的评分表，模型措辞一变就废。
   */
  it('★ 三个套件目录都能装载：real 用例必须写预算、必须带「命令」判据', () => {
    // `memory-index`（2026-11-12）是**纯 real 形态**的新套件：它测「词法零命中时索引能不能
    // 把模型引到那条记忆上」，所以没有脚本模式的对偶体，整体按 real 的口径校验。
    const real套件们: readonly string[] = ['real', 'memory-index']
    for (const 名 of ['core', 'memory', 'real', 'memory-index'] as const) {
      const 集 = 读用例集(join(仓根, 'eval', 'suites', 名))
      expect(集.用例s.length, `${名} 套件是空的`).toBeGreaterThan(0)
      for (const c of 集.用例s) {
        if (!real套件们.includes(名)) continue
        expect(c.脚本, `${c.name}：real 用例不能写「脚本」`).toBeUndefined()
        expect(c.预算, `${c.name}：real 用例必须写「预算」（真模式轮数没上界就是 N 倍账单）`).toBeDefined()
        expect(c.断言.命令 ?? [], `${c.name}：real 用例至少要有一条「命令」判据（跑任务自己的测试）`).not.toHaveLength(0)
      }
    }
  })

  it('★ 关组不铺记忆库：别的文件照旧，只有记忆文件被拿掉', async () => {
    const 见过: string[] = []
    const 用例记忆 = (): 用例 => ({
      ...真用例(),
      工作目录文件: {
        '.daluo/memory.jsonl': '{"$daluoFormat":1}\n',
        'scratch/queue.txt': '还差最后一步\n',
      },
    })
    const 看目录 = (目录: string) => {
      见过.push(...readdirSync(目录, { recursive: true }).map(String))
      铺日志(目录, [{ type: 'message/assistant', content: [{ type: 'text', text: '好' }] }])
    }
    await 跑用例(用例记忆(), { 执行器: 假执行器(看目录) })
    const 关 = await 跑用例(用例记忆(), { 执行器: 假执行器(看目录), 不带记忆库: true })
    expect(关.ok, '关组照样跑完').toBe(true)
    // 第一次（开组口径）看见了记忆文件，第二次没有 —— 两次的差只能来自这个开关。
    expect(见过.some((p) => p.includes('memory.jsonl')), '开组口径照旧铺记忆库').toBe(true)
    const 关组见过 = 见过.slice(-3)
    expect(关组见过.some((p) => p.includes('memory.jsonl')), '关组不许有记忆文件').toBe(false)
    expect(关组见过.some((p) => p.includes('queue.txt')), '别的文件不受影响').toBe(true)
  })
})
