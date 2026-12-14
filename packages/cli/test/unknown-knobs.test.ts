/**
 * 未识别的 `DALUO_*` 环境变量的**出声通道**（issue #45，`spec/config-guard.md` 演进「运行期同一条纪律」）。
 *
 * 判定本身在 core（`packages/core/test/config/unknown-knobs.test.ts`）；这里钉的是两件壳层的事：
 *  1. **文案**：一句话说清「这些名字没生效」，且**只点名不报值**；
 *  2. **接线不许漏一处**：四个入口（run / chat / serve 走 stderr，TUI 走 `bootNotices` 首屏）。
 *     漏一处的效果正好是「用户在那一入口里写了错名字却永远收不到提醒」——与没做这个功能等价，
 *     而读代码时看不出来（同 `auto-recall-knob.test.ts` 那条守卫的理由）。
 */
import { readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { 未识别旋钮出声, 未识别旋钮提示 } from '../src/knob-notice.ts'
import { resolveServeRuntime } from '../src/serve.ts'

describe('文案：未识别旋钮提示', () => {
  it('全都认识 → 不出声（`undefined`，不是空串——空串会被调用方当成一句话印出空行）', () => {
    expect(未识别旋钮提示({ DALUO_SESSION_MAX_TURNS: '3' })).toBeUndefined()
    expect(未识别旋钮提示({})).toBeUndefined()
  })

  it('★ 点名那个键，并说清它不生效', () => {
    const 提示 = 未识别旋钮提示({ DALUO_NOT_A_KNOB: '1' })
    expect(提示).toBeDefined()
    expect(提示).toContain('DALUO_NOT_A_KNOB')
    expect(提示).toContain('不会生效')
  })

  it('多个键一次说完（分号顿号串起来，不刷屏）', () => {
    const 提示 = 未识别旋钮提示({ DALUO_ZZZ: '1', daluo_aaa: '2' }) ?? ''
    expect(提示).toContain('DALUO_ZZZ')
    expect(提示).toContain('daluo_aaa')
    expect(提示.split('\n')).toHaveLength(1)
  })

  it('★ 只回名字不回值（凭证的值不许进这句文案）', () => {
    const 提示 = 未识别旋钮提示({ DALUO_LLM_API_KEYX: 'sk-live-真值' }) ?? ''
    expect(提示).toContain('DALUO_LLM_API_KEYX')
    expect(提示).not.toContain('sk-live')
  })
})

describe('通道：未识别旋钮出声', () => {
  it('认识的环境下一行都不写', () => {
    const 行: string[] = []
    未识别旋钮出声((l) => 行.push(l), { DALUO_LLM_MODEL: 'm' })
    expect(行).toEqual([])
  })

  it('★ 不认识时写**恰好一行**，且带产品前缀（headless 宿主按前缀认这一行的归属）', () => {
    const 行: string[] = []
    未识别旋钮出声((l) => 行.push(l), { DALUO_NOT_A_KNOB: '1' })
    expect(行).toHaveLength(1)
    expect(行[0]?.startsWith('daluo: ⚠ 未识别的环境变量：')).toBe(true)
    expect(行[0]).toContain('DALUO_NOT_A_KNOB')
  })
})

describe('★ 接线守卫：四个入口都要出声（漏一处 = 那一入口永远收不到提醒）', () => {
  const 根 = resolve(import.meta.dirname, '../../..')
  const 读 = (rel: string): string => readFileSync(join(根, 'packages/cli/src', rel), 'utf8')

  it('run / chat / serve 三处走 stderr，且**调用点**存在（import 了不调用不算）', () => {
    for (const rel of ['run.ts', 'chat.ts', 'serve.ts']) {
      expect(读(rel).includes('未识别旋钮出声((line)'), `${rel} 没有调用点`).toBe(true)
    }
  })

  it('serve 读的是**合并后的 env**（`.env` 里写错的名字也要报——托管平台没有 env 传参入口）', () => {
    // 前缀跟着**用户敲的命令名**走（`web` 是主名；敲 `serve` 才说 serve），见 spec/web-transport.md 入口节。
    // 2026-11-27：调用点搬进 `resolveServeRuntime`（桌面宿主与 web 共用同一份解析），
    // 告警经 `报` 落点输出——缺省仍是 stderr，所以两条一起断言，不放开「到底写哪」这条保证。
    const 文本 = 读('serve.ts')
    expect(文本).toContain('未识别旋钮出声((line) => 报(`daluo ${命令名}: ${line}`), merged)')
    expect(文本).toContain('process.stderr.write(`${line}\\n`)')
  })

  it('TUI 走 `bootNotices` 首屏（进 alt screen 后 stderr 会被清屏盖掉）', () => {
    const 文本 = 读('tui/tui.ts')
    const 起 = 文本.indexOf('bootNotices: [')
    const 止 = 文本.indexOf('].filter(', 起)
    expect(起, 'tui.ts 里找不到 bootNotices 数组').toBeGreaterThan(-1)
    expect(止, 'bootNotices 数组没有收尾的 .filter(').toBeGreaterThan(起)
    const 段 = 文本.slice(起, 止)
    expect(段, 'bootNotices 里没接未识别旋钮提示').toContain('未识别旋钮提示()')
    // 阴性对照：这一段确实只装「你写的东西没生效」那几条（不是随便找了个数组）
    expect(段).toContain('顶层错位提示(')
  })
})

/**
 * 行为判据（2026-11-27 补）：上面那条「serve 读 merged」原本是**源码文本**断言，
 * `serveServerOptions` 重构把调用点搬进 `resolveServeRuntime` 后它就失效了。
 * 文本断言证明不了「真的会出声」——所以这里直接调用共享解析，验两件事：
 * ①注入的 `报` 收到这一行；②没注入时缺省落到 stderr。
 */
describe('★ 行为判据：serve 的共享运行态解析（不靠源码文本）', () => {
  it('resolveServeRuntime 把未识别旋钮交给 报 回调；缺省时写 stderr', async () => {
    const 目录 = await mkdtemp(join(tmpdir(), 'daluo-serve-runtime-'))
    // 解析运行态会真读 LLM 配置：干净机器（CI）没有用户配置/项目 .env 时必须由用例自己给。
    const 假LLM = {
      DALUO_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      DALUO_LLM_API_KEY: 'k',
      DALUO_LLM_MODEL: 'm',
    }

    const 行: string[] = []
    await resolveServeRuntime({ cwd: 目录, env: { ...假LLM, DALUO_NOT_A_KNOB: '1' }, 报: (l) => 行.push(l) })
    expect(行.some((l) => l.includes('DALUO_NOT_A_KNOB')), `报 回调没收到：${行.join(' | ')}`).toBe(true)

    const 写 = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    let 写到了 = false
    try {
      await resolveServeRuntime({ cwd: 目录, env: { ...假LLM, DALUO_NOT_A_KNOB: '2' } })
      // 必须在 restore **之前**取样：mockRestore 会连同 mock.calls 一起清空。
      写到了 = 写.mock.calls.some(([块]) => String(块).includes('DALUO_NOT_A_KNOB'))
    } finally {
      写.mockRestore()
    }
    expect(写到了, '缺省落点没有写 stderr').toBe(true)
  })
})
