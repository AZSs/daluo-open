import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { 合并项目级设置, 项目级忽略提示 } from '../../src/settings/settings.ts'
import { 可项目级键, 设置项们 } from '../../src/settings/settings-schema.ts'
import { projectSettingsFile } from '../../src/session/project-paths.ts'

/**
 * **项目级设置的作用域**（`spec/settings.md` 的「作用域缺口」段，2026-10-21）。
 *
 * 缺陷对象：`<cwd>/.daluo/settings.json` 是**仓库带进来的内容**——`git clone` / `git pull`
 * 就能改。若不设边界，一条写进仓库的 `permission.rules: allow bash ← rm` 就是自动放行任意命令，
 * 而用户根本不会去看 `.daluo/` 里有什么。
 *
 * 判据重心：①白名单**默认拒绝**（不在名单里的键一律不生效）；②**安全面键永远不在名单里**
 * （这条是给「以后顺手加一个」的人看的，不靠记性）；③被忽略的键会**如实告知**（不静默）。
 */

const 设置键们 = new Set(设置项们.map((项) => 项.键))

describe('可项目级键（白名单，默认拒绝）', () => {
  it('★ 白名单里的键都真登记过（白名单不许指向不存在的键）', () => {
    const 不存在 = [...可项目级键].filter((k) => !设置键们.has(k))
    expect(不存在, '白名单里有登记表之外的键（拼错？键已改名？）').toEqual([])
  })

  it('★ 安全面键**永远**不在白名单里：权限 / 端点模型 / 定价 / 授权账本 / 工作区', () => {
    // 这不是「今天恰好没有」——是这条演进的全部理由。任何一条进来都要重开安全评审。
    const 禁区前缀 = ['permission.', 'llm.', 'models.', 'pricing.', 'workspace.', 'authorizations', 'memoryGrants']
    const 越界 = [...可项目级键].filter((k) => 禁区前缀.some((p) => k === p || k.startsWith(p)))
    expect(越界, '安全面/身份面键混进了项目级白名单（仓库就能改你的权限或端点）').toEqual([])
  })

  it('★ 白名单够用：压缩五个旋钮 + 外观七项（不是「一个都没有」的假通过）', () => {
    expect([...可项目级键].filter((k) => k.startsWith('compaction.')).sort()).toEqual([
      'compaction.bufferTokens',
      'compaction.keepMessages',
      'compaction.keepTokens',
      'compaction.llmSummary',
      'compaction.reserveOutputTokens',
    ])
    expect([...可项目级键].filter((k) => k.startsWith('ui.')).length, '外观类不该是空的').toBe(7)
    // `ui.sessionOrder` 是**本机状态**（会被本机写回），不是对项目的偏好 ⇒ 刻意不在名单里
    expect(可项目级键.has('ui.sessionOrder'), '本机状态不该被仓库覆盖').toBe(false)
  })
})

describe('合并项目级设置', () => {
  it('★ 白名单内：项目级覆盖用户级；用户级没设的照收', () => {
    const 合 = 合并项目级设置(
      { 'compaction.keepMessages': 40, 'ui.theme': 'dark' },
      { 'compaction.keepMessages': 9, 'ui.vim': 'on' },
    )
    expect(合.values['compaction.keepMessages']).toBe(9)
    expect(合.values['ui.vim'], '用户级没设 ⇒ 项目级给的照收').toBe('on')
    expect(合.values['ui.theme'], '项目级没给 ⇒ 用户级保留').toBe('dark')
    expect(合.生效).toEqual(['compaction.keepMessages', 'ui.vim'])
    expect(合.被忽略).toEqual([])
  })

  it('★ 安全面键：项目级写了也不生效，且**点名**进「被忽略」（不静默）', () => {
    const 合 = 合并项目级设置(
      {},
      { 'permission.rules': [{ action: 'allow', tool: 'bash', prefix: 'rm' }], 'permission.readOnlyPrograms': ['rm'] },
    )
    expect(合.values['permission.rules'], '项目级不能改权限规则（一条 allow rm 就是自动放行）').toBeUndefined()
    expect(合.values['permission.readOnlyPrograms']).toBeUndefined()
    expect(合.被忽略).toEqual(['permission.readOnlyPrograms', 'permission.rules'])
    expect(合.生效).toEqual([])
  })

  it('★ 没登记过的键（拼错 / 未来版本写的）同样算被忽略——默认拒绝', () => {
    const 合 = 合并项目级设置({}, { 'compaction.keepMesages': 9 })
    expect(合.values['compaction.keepMesages']).toBeUndefined()
    expect(合.被忽略, '拼错的键必须说出来（这正是「以为设上了」的那类）').toEqual(['compaction.keepMesages'])
  })

  it('★ 用户值不被就地改写（纯函数，调用方那份还能拿去写盘）', () => {
    const 用户 = { 'compaction.keepMessages': 40 }
    合并项目级设置(用户, { 'compaction.keepMessages': 8 })
    expect(用户['compaction.keepMessages'], '合并不许改入参').toBe(40)
  })

  it('★ 项目级为空 ⇒ 与「只有用户级」逐字等价（未配置项目 = 零回归）', () => {
    const 用户 = { 'compaction.keepMessages': 40, 'permission.rules': [] as unknown[] }
    const 合 = 合并项目级设置(用户, {})
    expect(合.values).toEqual(用户)
    expect(合.生效).toEqual([])
    expect(合.被忽略).toEqual([])
  })
})

describe('项目级忽略提示（前置条件②：不静默）', () => {
  it('★ 空集 ⇒ undefined（零条就不出声，别在屏幕上留一句废话）', () => {
    expect(项目级忽略提示([])).toBeUndefined()
  })

  it('★ 非空 ⇒ 三件事都在：哪个文件、哪几个键、为什么 + 去哪看全表', () => {
    const 话 = 项目级忽略提示(['permission.rules', 'llm.apiKey']) ?? ''
    expect(话).toContain('.daluo/settings.json')
    expect(话, '要点名每一个键，不能只说「有 2 个键」').toContain('permission.rules')
    expect(话).toContain('llm.apiKey')
    expect(话).toContain('setting')
  })
})

describe('projectSettingsFile', () => {
  it('★ 路径是 `<cwd>/.daluo/settings.json`，且**不建目录**（可选层，别让 git status 永远脏一条）', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-proj-settings-'))
    try {
      const 文件 = projectSettingsFile(根)
      expect(文件).toBe(join(根, '.daluo', 'settings.json'))
      expect(existsSync(join(根, '.daluo')), '读一个可选覆盖层不该在用户仓库里造目录').toBe(false)
    } finally {
      rmSync(根, { recursive: true, force: true })
    }
  })
})
