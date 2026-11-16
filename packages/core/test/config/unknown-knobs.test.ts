/**
 * 未识别的 `DALUO_*` 环境变量（issue #45，`spec/config-guard.md` 演进「运行期同一条纪律」）。
 *
 * 缺陷形态：产品对**写错名字 / 大小写写反 / 旧版本旋钮**的 `DALUO_*` 一律静默忽略——进程照常跑完，
 * 唯一线索是「行为没变」。外部评测平台实踩：候选配置设了 `DALUO_TOOL_RESULT_MAX_CHARS=8000`，
 * 而镜像里是旧 bundle（不含该旋钮）⇒ 三组读数被归因给一个**从未生效的配置**。
 *
 * 这里钉三件事：
 *  1. **判定本身**（认识的键不报 / 不认识的报 / 大小写不敏感 / 前缀外的键不管）；
 *  2. **只回名字不回值**（`DALUO_LLM_API_KEY` 这类键的值是凭证，告警只需要点名）；
 *  3. **名单不塌陷**（空名单上的「一个都不报」是真命题，不是通过——下面有下限断言）。
 */
import { describe, expect, it } from 'vitest'

import { 已知旋钮名 } from '../../src/config/knob-names.generated.ts'
import { 未识别的旋钮 } from '../../src/config/unknown-knobs.ts'

describe('名单本身：生成物够大（否则空集上的零告警是真命题，不是通过）', () => {
  it('★ 名单条目数在下限之上，且都是 `DALUO_` 名字', () => {
    expect(已知旋钮名.length).toBeGreaterThanOrEqual(30)
    for (const n of 已知旋钮名) expect(n).toMatch(/^DALUO_[A-Z0-9_]+$/)
  })
})

describe('判定：未识别的旋钮', () => {
  it('认识的旋钮一个都不报（含 `DALUO_SESSION_MAX_TURNS` 与 schema 面读的 `DALUO_LLM_*`）', () => {
    expect(未识别的旋钮({ DALUO_SESSION_MAX_TURNS: '3', DALUO_LLM_CONTEXT_WINDOW_TOKENS: '64000' })).toEqual([])
  })

  it('★ 不认识的键要报（拼错 / 旧版本旋钮）', () => {
    expect(未识别的旋钮({ DALUO_NOT_A_KNOB: '1' })).toEqual(['DALUO_NOT_A_KNOB'])
    // 值不参与判定：空值也是「你设了、它没生效」
    expect(未识别的旋钮({ DALUO_NOT_A_KNOB: '' })).toEqual(['DALUO_NOT_A_KNOB'])
  })

  it('★ 大小写写错也要报（`daluo_x` / `Daluo_X` 产品都不读）', () => {
    expect(未识别的旋钮({ daluo_session_max_turns: '3' })).toEqual(['daluo_session_max_turns'])
    expect(未识别的旋钮({ Daluo_Session_Max_Turns: '3' })).toEqual(['Daluo_Session_Max_Turns'])
  })

  it('`DALUO_` 前缀之外的键一概不管（PATH / HOME 之类不许进告警）', () => {
    expect(未识别的旋钮({ PATH: '/usr/bin', DALUO_LLM_MODEL: 'm', XDALUO_FOO: '1' })).toEqual([])
  })

  it('★ 只回名字，绝不回值（凭证的值不许进告警文案）', () => {
    const 出 = 未识别的旋钮({ sk: 'secret-value-here', DALUO_LLM_API_KEYX: 'sk-live-值' })
    expect(出).toEqual(['DALUO_LLM_API_KEYX'])
    expect(出.join('\n')).not.toContain('sk-live')
  })

  it('多个未识别键排序输出（同一份环境每次启动文案一致，便于判据与肉眼对读）', () => {
    expect(未识别的旋钮({ DALUO_ZZZ: '1', daluo_aaa: '2', DALUO_MMM: '3' })).toEqual(['DALUO_MMM', 'DALUO_ZZZ', 'daluo_aaa'])
  })

  it('可以注入已知集合（判据与其它宿主复用判定，不依赖生成物的当时内容）', () => {
    expect(未识别的旋钮({ DALUO_ONLY_IN_SET: '1' }, new Set(['DALUO_ONLY_IN_SET']))).toEqual([])
    expect(未识别的旋钮({ DALUO_ONLY_IN_SET: '1' }, new Set())).toEqual(['DALUO_ONLY_IN_SET'])
  })
})
