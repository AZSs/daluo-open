import { describe, expect, it } from 'vitest'

import {
  DEFAULT_OUTPUT_FORMAT,
  OUTPUT_FORMATS,
  buildErrorPayload,
  buildResultPayload,
  isStructuredFormat,
  ndjsonLine,
  parseOutputFormat,
} from '../src/output.ts'
import { exitCodeForStopReason } from '../src/errors.ts'

/**
 * `--output-format` 的**纯函数面**（spec/cli-structured-output.md）。
 *
 * 为什么单独立一份而不并进 e2e：`parseOutputFormat` / `buildResultPayload` 的口径
 * （缺省档、非法值必须抛、`is_error` 与退出码同源、`turns`/`usage` 有才带）是**判定**，
 * 真子进程那条只证明「接线对了」，证明不了这几格边界。
 */

describe('parseOutputFormat：三档 + 缺省 + 非法值 fail loud', () => {
  it('缺省（undefined）⇒ text（老档不动）', () => {
    expect(parseOutputFormat(undefined)).toBe('text')
    expect(DEFAULT_OUTPUT_FORMAT).toBe('text')
  })

  it('三档逐值原样返回（OUTPUT_FORMATS 是唯一清单，usage 文案也据它）', () => {
    expect([...OUTPUT_FORMATS]).toEqual(['text', 'json', 'stream-json'])
    for (const f of OUTPUT_FORMATS) expect(parseOutputFormat(f)).toBe(f)
  })

  it('★ 非法值抛错、不静默退化成 text（静默退化 ⇒ 脚本静默拿到人读文本，最难自查的一类失败）', () => {
    expect(() => parseOutputFormat('yaml')).toThrow(/output-format/)
    expect(() => parseOutputFormat('')).toThrow(/output-format/)
    // 大小写不宽容：`JSON` 不是本仓的档位名（宽容化会让「写错的档」看起来能用）
    expect(() => parseOutputFormat('JSON')).toThrow(/output-format/)
  })
})

describe('isStructuredFormat：只有 text 不结构化', () => {
  it('text ⇒ false（stdout 保持现状）；json / stream-json ⇒ true（stdout 让给结构化数据）', () => {
    expect(isStructuredFormat('text')).toBe(false)
    expect(isStructuredFormat('json')).toBe(true)
    expect(isStructuredFormat('stream-json')).toBe(true)
  })
})

describe('buildResultPayload：result 对象（spec §2）', () => {
  const base = { sessionId: 's-1', logFile: '/tmp/s-1.jsonl', reply: '干完了。', durationMs: 12 }

  it('★ 无 stopReason ⇒ subtype=success / is_error=false / 不带 stop_reason', () => {
    const p = buildResultPayload(base)
    expect(p.type).toBe('result')
    expect(p.subtype).toBe('success')
    expect(p.is_error).toBe(false)
    expect('stop_reason' in p).toBe(false)
    expect(p.session_id).toBe('s-1')
    expect(p.log_file).toBe('/tmp/s-1.jsonl')
    expect(p.result).toBe('干完了。')
    expect(p.duration_ms).toBe(12)
  })

  it('★ 非成功档 ⇒ subtype=stopReason / is_error=true / stop_reason 同值', () => {
    const p = buildResultPayload({ ...base, stopReason: 'budget-turns' })
    expect(p.subtype).toBe('budget-turns')
    expect(p.is_error).toBe(true)
    expect(p.stop_reason).toBe('budget-turns')
  })

  it('★ plan-submitted 是唯一算成功的档（`G9-03` 的口径）⇒ is_error=false（is_error 与退出码同源，不是「非 success 即错」）', () => {
    const p = buildResultPayload({ ...base, stopReason: 'plan-submitted' })
    expect(p.subtype).toBe('plan-submitted')
    expect(p.is_error).toBe(false)
    expect(p.stop_reason).toBe('plan-submitted')
  })

  it('其余非成功档一律 is_error=true（与 errors.ts 的 STOP_REASON_EXIT_CODES 同源）', () => {
    for (const r of ['goal-incomplete', 'repeat-loop', 'compaction-failed'] as const) {
      expect(buildResultPayload({ ...base, stopReason: r }).is_error).toBe(true)
    }
  })

  /**
   * 墙钟耗尽要**在结构化输出里可区分**（`spec/budget.md` 演进「墙钟」，issue #46）。
   *
   * 为什么单独钉这一条：评测侧此前只看到 `exit=null`（被 SIGKILL），于是把「预算不够」记成
   * 「模型不会做」——把 30 分钟烧掉 5.8M prompt token 的那次读成了能力问题。产品自己停下来的话，
   * `subtype` / `stop_reason` 必须能指名 `budget-time`（与 `budget-turns` 同样是预算档，
   * 但 `budget-turns` 单列退出码 53，时长档走通用失败 1）。
   */
  it('★ budget-time 在结构化输出里可区分（subtype / stop_reason 同为 budget-time，is_error=true）', () => {
    const p = buildResultPayload({ ...base, stopReason: 'budget-time' })
    expect(p.subtype).toBe('budget-time')
    expect(p.stop_reason).toBe('budget-time')
    expect(p.is_error).toBe(true)
    // 与轮次档**不同**的退出码（53 是轮次专用）；这一条防「两个预算档在脚本眼里等价」
    expect(exitCodeForStopReason('budget-time')).not.toBe(exitCodeForStopReason('budget-turns'))
  })

  /**
   * `budget_ms`（2026-11-16，issue #47）：`budget-time` 是**回合边界**判据，实际停止必然晚于上限
   * ⇒ 宿主必须能拿到「我们内部设的是多少」才能算超出量（也就是设自己的硬超时时该留多少余量）。
   *
   * 两档都要断：只断「有」会让「恒写 0 / 恒写 undefined 键」的实现也绿（缺账不当 0 是既有口径）。
   */
  it('★ duration 上限外化成 budget_ms；没设时长上限时字段整块不出现（不写 0、不写 null）', () => {
    const 有 = buildResultPayload({ ...base, stopReason: 'budget-time', durationMs: 1_717_500, budgetMs: 1_500_000 })
    expect(有.budget_ms).toBe(1_500_000)
    // 宿主算超出量的口径：duration_ms - budget_ms（这一条同时钉住「两个字段都在同一行载荷里」）
    expect(有.duration_ms - 有.budget_ms!).toBe(217_500)

    const 没设 = buildResultPayload(base)
    expect('budget_ms' in 没设).toBe(false)
  })

  /**
   * `background_tasks_pending`（2026-11-19，issue #48）：run 收尾时**仍在跑**的后台任务数。
   *
   * 宿主需要它来知道「这次停止有没有留下尾巴」——后台任务是进程内运行态（进程死即灭），
   * 收尾会终止它们；这个数说的是「终止前还剩几个」。**有才带**（>0），0 不写成字段：
   * 没尾巴时它没有信息量，写 0 只会让宿主以为要处理一个「0 号尾巴」。
   */
  it('★ 收尾时在跑的后台任务数外化成 background_tasks_pending；0 / 缺省都不写字段（不写 0、不写 null）', () => {
    const 有 = buildResultPayload({ ...base, backgroundTasksPending: 2 })
    expect(有.background_tasks_pending).toBe(2)
    // 两档都要断：只断「有」会让「恒写 0」也绿（缺账不当 0 是本仓一以贯之的口径）
    expect('background_tasks_pending' in buildResultPayload({ ...base, backgroundTasksPending: 0 })).toBe(false)
    expect('background_tasks_pending' in buildResultPayload(base)).toBe(false)
  })

  it('turns / usage：有才带，不编造（对齐 run 的既有口径）', () => {
    expect('turns' in buildResultPayload(base)).toBe(false)
    expect('usage' in buildResultPayload(base)).toBe(false)
    const p = buildResultPayload({ ...base, turns: 3, usage: { promptTokens: 5, completionTokens: 5 } })
    expect(p.turns).toBe(3)
    expect(p.usage).toEqual({ promptTokens: 5, completionTokens: 5 })
  })

  /**
   * 水位 + 窗口（2026-10-22，GitHub issue #2）：宿主要能算「还剩多少」。
   *
   * 判据钉两件事：①**字段名**是 snake_case（与 `session_id`/`stop_reason` 同一套，宿主按一个规矩解析）；
   * ②`context_tokens` **有才带**——没量到（一次请求都没发成）时不许写 0，那是本仓一以贯之的
   * 「缺账不当 0」（`run-output.ts:29` 与 `token-meter.ts` 的 `overhead` 同一口径）。
   */
  it('★ 上下文水位/窗口：带上就叫 context_tokens / context_window（snake_case，与既有字段同一套）', () => {
    const p = buildResultPayload({ ...base, contextTokens: 37_400, contextWindow: 128_000 })
    expect(p.context_tokens).toBe(37_400)
    expect(p.context_window).toBe(128_000)
  })

  it('★ 没量到就不带（缺账不当 0）：两个字段各自独立缺省', () => {
    const 都没有 = buildResultPayload(base)
    expect('context_tokens' in 都没有).toBe(false)
    expect('context_window' in 都没有).toBe(false)
    // 有窗口没水位（请求一次都没成）——窗口照给，水位不编
    const 只窗口 = buildResultPayload({ ...base, contextWindow: 128_000 })
    expect('context_tokens' in 只窗口).toBe(false)
    expect(只窗口.context_window).toBe(128_000)
  })
})

/**
 * 结构化**错误**行（2026-10-22，GitHub issue #3）：宿主（把 daluo 当子进程）要能机器判别
 * 「该换凭证 / 该重试 / 该报给人」，而不是对 stderr 做正则。
 *
 * 判据的独立性：`code` 与 `retryable` **不是本函数算的**（那是 `errors.ts` 的 `classifyCliError` +
 * `HOST_RETRYABLE` 的事），这里只钉**线的形状**——`type` 必须是 `'error'`（宿主据此与 `result` 分流）、
 * 三个字段名不许漂、`detail` 逐字是传进来的那句（不在这里改写人话）。
 */
describe('buildErrorPayload：错误行（与 result 同一条 stdout 契约，靠 type 分流）', () => {
  it('★ 形状：type=error + code/retryable/detail 原样带出（code 是闭集里的值，不是散文）', () => {
    const p = buildErrorPayload({ code: 'auth', retryable: false, detail: '401 Unauthorized' })
    expect(p).toEqual({ type: 'error', code: 'auth', retryable: false, detail: '401 Unauthorized' })
  })

  it('★ 与 result 靠 `type` 分得开（宿主的唯一分流依据）', () => {
    const 错 = buildErrorPayload({ code: 'network', retryable: true, detail: 'fetch failed' })
    const 果 = buildResultPayload({ sessionId: 's', logFile: '/tmp/s.jsonl', reply: '', durationMs: 1 })
    expect(错.type).toBe('error')
    expect(果.type).toBe('result')
  })

  it('★ 一行一条：detail 里的换行被转义（NDJSON 前提，与 result 同一条通道）', () => {
    const line = ndjsonLine(buildErrorPayload({ code: 'unknown', retryable: false, detail: '第一行\n第二行' }))
    expect(line.split('\n').length).toBe(2) // 只有末尾那个换行
    expect(JSON.parse(line).detail).toBe('第一行\n第二行')
  })
})

describe('ndjsonLine：一行一条，绝不含内嵌换行', () => {
  it('★ 值里带换行的字符串被转义 ⇒ 输出只有一个 `\\n`（在末尾）', () => {
    const line = ndjsonLine({ a: '第一行\n第二行' })
    expect(line.endsWith('\n')).toBe(true)
    expect(line.split('\n').length).toBe(2) // 尾换行 + 中间无换行
    expect(JSON.parse(line)).toEqual({ a: '第一行\n第二行' })
  })

  it('一行可原样 parse 回来（round-trip）——`json`/`stream-json` 两条通道的共同前提', () => {
    const ev = { sessionId: 's', seq: 1, ts: '2026-09-29T00:00:00.000Z', type: 'message/user', content: '问' }
    expect(JSON.parse(ndjsonLine(ev))).toEqual(ev)
  })
})
