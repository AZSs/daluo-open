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
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { 未识别旋钮出声, 未识别旋钮提示 } from '../src/knob-notice.ts'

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
    // 前缀跟着**用户敲的命令名**走（`web` 是主名；敲 `serve` 才说 serve），见 spec/web-transport.md 入口节
    expect(读('serve.ts')).toContain('未识别旋钮出声((line) => process.stderr.write(`daluo ${命令名}: ${line}\\n`), merged)')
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
