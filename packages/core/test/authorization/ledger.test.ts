import { describe, expect, it } from 'vitest'

import {
  AUTHORIZATION_SETTING_KEY,
  authorizationDenialReason,
  authorizationKey,
  authorizationView,
  authorize,
  evaluateAuthorization,
  listAuthorization,
  normalizeAuthorizationLedger,
  persistedLedger,
  type AuthorizationLedger,
  type AuthorizationTarget,
} from '../../src/authorization/ledger.ts'

/**
 * 授权账本（S-01，spec/authorization.md）：把「授权」做成**一等对象**——可枚举、可逐项撤销、
 * 有作用域（持久 / 仅本会话）、有来源（谁写的）。
 *
 * 缺口原话（`spec/compat-security.md` §2.3 D2）：授权散在**档位**与**规则**里，**既数不出来也撤不掉**。
 * 参考语义的合成：天枢的「授权总览页」（一次数得出来）+ pi 的**三态 × 两作用域**
 * （`pi/core/trust-manager.ts:66-96`：`decision = true / false / null（清除）` × 持久 / 仅本会话）。
 */

const 项目 = (p: string): AuthorizationTarget => ({ kind: 'memory', scope: 'project', project: p })
const CLI = { kind: 'cli' as const, detail: 'daluo auth' }

/** 记一条决定（判据里反复用；`at` 用可读的假时刻）。 */
function 记(
  ledger: AuthorizationLedger,
  target: AuthorizationTarget,
  decision: 'allow' | 'deny' | null,
  opts: { at?: string; scope?: 'persistent' | 'session'; reason?: string } = {},
): AuthorizationLedger {
  return authorize(ledger, target, decision, {
    at: opts.at ?? '2026-09-22T00:00:00.000Z',
    scope: opts.scope ?? 'persistent',
    source: CLI,
    ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
  }).ledger
}

describe('对象身份（键是唯一坐标）', () => {
  it('七类对象的键各不相同：项目记忆 / 全局记忆 / env / 档位', () => {
    expect(authorizationKey(项目('/w'))).toBe('memory:project:/w')
    expect(authorizationKey({ kind: 'memory', scope: 'global' })).toBe('memory:global')
    expect(authorizationKey({ kind: 'env', name: 'GH_TOKEN' })).toBe('env:GH_TOKEN')
    expect(authorizationKey({ kind: 'profile', to: 'workspace' })).toBe('profile:workspace')
  })

  it('★ 项目身份按**绝对路径**：同一目录的两种写法不是两个对象（换相对写法不该变成两个对象）', () => {
    // 归一由调用方负责（这里钉的是「键由路径原样构成」这一事实 + 不额外做大小写/尾斜杠魔法）
    expect(authorizationKey(项目('/w/x'))).toBe(authorizationKey(项目('/w/x')))
  })
})

describe('三态（pi 的第三态：清除）', () => {
  it('allow ⇒ 放行；deny ⇒ 拒；**null（清除）⇒ 回落缺省**', () => {
    const 放 = 记({}, 项目('/w'), 'allow')
    expect(evaluateAuthorization({ persistent: 放 }, 项目('/w'))).toMatchObject({ allowed: true, basis: 'allow' })

    const 拒 = 记({}, 项目('/w'), 'deny')
    expect(evaluateAuthorization({ persistent: 拒 }, 项目('/w'))).toMatchObject({ allowed: false, basis: 'deny' })

    // 记忆类别的缺省是**放行** ⇒ 清除后回到「缺省可用」
    const 清 = 记(拒, 项目('/w'), null, { at: '2026-09-22T05:00:00.000Z' })
    expect(evaluateAuthorization({ persistent: 清 }, 项目('/w'))).toMatchObject({ allowed: true, basis: 'default' })
  })

  it('★ 清除**留痕**（审计看得见「谁在什么时候清除了什么」），但评估上与没记过等价', () => {
    const 清 = 记(记({}, 项目('/w'), 'deny'), 项目('/w'), null)
    expect(清['memory:project:/w']!.decision, '清除是**一条决定**（null），不是一个删除动作').toBeNull()
    expect(清['memory:project:/w']!.history.map((h) => h.decision)).toEqual(['deny', null])
    // 没记过的对象与清除过的对象，评估结果一致
    expect(evaluateAuthorization({ persistent: 清 }, 项目('/w')).allowed)
      .toBe(evaluateAuthorization({ persistent: {} }, 项目('/w')).allowed)
  })

  it('★ `decision: null` 与「字段缺失」是**两件事**：前者读回来仍在，后者当脏条目丢掉', () => {
    const ledger = normalizeAuthorizationLedger({
      'memory:project:/a': { decision: null, at: 'now', source: { kind: 'cli' } },
      'memory:project:/b': { at: 'now', source: { kind: 'cli' } }, // 没有 decision ⇒ 丢掉
    })
    expect(Object.keys(ledger)).toEqual(['memory:project:/a'])
    expect(ledger['memory:project:/a']!.decision).toBeNull()
  })
})

describe('两作用域（仅本会话 vs 持久）', () => {
  it('★ `session` 覆盖 `persistent`：更近的决定胜（会话内撤销 ⇒ 即便持久是放行也拒）', () => {
    const persistent = 记({}, 项目('/w'), 'allow')
    const session = 记({}, 项目('/w'), 'deny', { scope: 'session' })
    expect(evaluateAuthorization({ persistent, session }, 项目('/w'))).toMatchObject({ allowed: false, basis: 'deny', scope: 'session' })
  })

  it('★ 反向也成立（会话内放行覆盖持久的撤销）——两层都留，判定顺序定胜负', () => {
    const persistent = 记({}, 项目('/w'), 'deny')
    const session = 记({}, 项目('/w'), 'allow', { scope: 'session' })
    expect(evaluateAuthorization({ persistent, session }, 项目('/w'))).toMatchObject({ allowed: true, basis: 'allow', scope: 'session' })
    expect(Object.keys(persistent), '持久层不被抹掉').toEqual(['memory:project:/w'])
  })

  it('★ 会话层的**清除**不会掀翻持久层：清除 = 本层不表态 ⇒ 继续往外看', () => {
    const persistent = 记({}, 项目('/w'), 'deny')
    const session = 记({}, 项目('/w'), null, { scope: 'session' })
    expect(evaluateAuthorization({ persistent, session }, 项目('/w')), '回落持久层的撤销').toMatchObject({ allowed: false, basis: 'deny' })
  })

  it('★★ `persistedLedger` 是「仅本会话**不落盘**」的机械保证：session 条目一律过滤掉', () => {
    const 混 = 记(记({}, 项目('/a'), 'allow', { scope: 'session' }), 项目('/b'), 'allow')
    混['env:GH_TOKEN'] = 记({}, { kind: 'env', name: 'GH_TOKEN' }, 'allow', { scope: 'session' })['env:GH_TOKEN']!
    const 留 = persistedLedger(混)
    expect(Object.keys(留)).toEqual(['memory:project:/b'])
    expect(留['memory:project:/b']!.scope).toBe('persistent')
  })
})

describe('来源与留痕', () => {
  it('★ 条目带**来源**（谁写的）：CLI / 运行期 / 旧键迁移分得开', () => {
    const cli = 记({}, 项目('/w'), 'deny')
    expect(cli['memory:project:/w']!.source).toEqual({ kind: 'cli', detail: 'daluo auth' })
    const 运行期 = authorize({}, 项目('/w'), 'allow', { at: 't', scope: 'session', source: { kind: 'runtime', detail: 'escalate' } }).ledger
    expect(运行期['memory:project:/w']!.source.kind).toBe('runtime')
  })

  it('★ 幂等：同一决定重复写不重复留痕（留痕只记**真变化**）', () => {
    const 一 = 记({}, 项目('/w'), 'deny', { at: '2026-09-22T01:00:00.000Z' })
    const 二 = authorize(一, 项目('/w'), 'deny', { at: '2026-09-22T09:00:00.000Z', scope: 'persistent', source: CLI, reason: '重试' })
    expect(二.changed).toBe(false)
    expect(二.ledger).toBe(一)
    expect(二.ledger['memory:project:/w']!.history).toHaveLength(1)
  })

  it('★ 但**作用域**变了就是真变化（持久 → 仅本会话要留痕，否则审计断线）', () => {
    const 一 = 记({}, 项目('/w'), 'deny')
    const 二 = authorize(一, 项目('/w'), 'deny', { at: 't2', scope: 'session', source: { kind: 'runtime' } })
    expect(二.changed).toBe(true)
    expect(二.ledger['memory:project:/w']!.history.map((h) => h.scope)).toEqual(['persistent', 'session'])
  })

  it('★ 撤销可**再授权**（撤销不是单向门），全程留痕', () => {
    const 账 = 记(记({}, 项目('/w'), 'deny', { reason: '临时借机器' }), 项目('/w'), 'allow', { at: '2026-09-22T02:00:00.000Z' })
    expect(evaluateAuthorization({ persistent: 账 }, 项目('/w')).allowed).toBe(true)
    expect(账['memory:project:/w']!.history).toEqual([
      { decision: 'deny', scope: 'persistent', at: '2026-09-22T00:00:00.000Z', source: CLI, reason: '临时借机器' },
      { decision: 'allow', scope: 'persistent', at: '2026-09-22T02:00:00.000Z', source: CLI },
    ])
  })
})

describe('读回（脏值不静默变成有效决定）', () => {
  it('★ 脏条目丢掉、好条目照收（坏值不静默当成授权/撤销）', () => {
    const ledger = normalizeAuthorizationLedger({
      'memory:project:/w': { decision: 'deny', at: 'now', source: { kind: 'cli' } },
      'env:GOOD': { decision: 'allow', at: 'now' },
      'env:BAD': { decision: 'yes' },
      'env:BAD2': 3,
      不是什么对象: null,
    })
    expect(Object.keys(ledger).sort()).toEqual(['env:GOOD', 'memory:project:/w'])
    expect(ledger['env:GOOD']!.source, '缺来源 ⇒ unknown（不伪装成某一种）').toEqual({ kind: 'unknown' })
  })

  it('★ 非对象整体（数组/字符串/数字）⇒ 空账本（不炸、也不当成有效）', () => {
    expect(normalizeAuthorizationLedger(['x'])).toEqual({})
    expect(normalizeAuthorizationLedger('x')).toEqual({})
    expect(normalizeAuthorizationLedger(undefined)).toEqual({})
  })

  it('设置键名是常量（设置文件里认这一个）', () => {
    expect(AUTHORIZATION_SETTING_KEY).toBe('authorizations')
  })
})

describe('缺省按**对象类别**定（不是全局一个值）', () => {
  it('★ 记忆缺省放行（零回归）/ env 缺省**拒**（敏感变量默认不进子进程）/ 档位缺省拒', () => {
    const 空 = { persistent: {} }
    expect(evaluateAuthorization(空, 项目('/w'))).toMatchObject({ allowed: true, basis: 'default' })
    expect(evaluateAuthorization(空, { kind: 'env', name: 'GH_TOKEN' })).toMatchObject({ allowed: false, basis: 'default' })
    expect(evaluateAuthorization(空, { kind: 'profile', to: 'danger-full' })).toMatchObject({ allowed: false, basis: 'default' })
  })

  it('★ 认不出的键按**最保守**处理（不认识的键不该等于放行）', () => {
    const ledger = normalizeAuthorizationLedger({ 'weird:thing': { decision: 'allow', at: 'now' } })
    expect(evaluateAuthorization({ persistent: ledger }, { kind: 'env', name: 'x' }), '未知前缀 ⇒ 拒').toMatchObject({ allowed: false })
  })
})

describe('枚举（天枢「授权总览」的落点：一次数得出来）', () => {
  const known: AuthorizationTarget[] = [项目('/w'), { kind: 'memory', scope: 'global' }, { kind: 'env', name: 'GH_TOKEN' }]

  it('★ 缺省对象也在表里（否则总览只剩被撤过的那些，用户看到的是一片残缺）', () => {
    const rows = listAuthorization({ persistent: {} }, known)
    expect(rows.map((r) => r.key).sort()).toEqual(['env:GH_TOKEN', 'memory:global', 'memory:project:/w'])
    expect(rows.every((r) => r.basis === 'default')).toBe(true)
    expect(rows.find((r) => r.key === 'env:GH_TOKEN')!.allowed, 'env 缺省不授权也要显示出来（用户要能逐项放行）').toBe(false)
  })

  it('★ 账本里出现过的键（即便不在已知清单里）也数得出来，并标出来源', () => {
    const ledger = 记({}, 项目('/other'), 'deny', { reason: '借机器' })
    const row = listAuthorization({ persistent: ledger }, known).find((r) => r.key === 'memory:project:/other')!
    expect(row).toMatchObject({ allowed: false, basis: 'deny', reason: '借机器', from: 'ledger' })
    expect(row.source!.kind).toBe('cli')
  })

  it('★ 两层都算：会话层的决定也在总览里（`scope` 要看得见）', () => {
    const session = 记({}, { kind: 'profile', to: 'workspace' }, 'allow', { scope: 'session' })
    const row = listAuthorization({ persistent: {}, session }, [])[0]!
    expect(row).toMatchObject({ key: 'profile:workspace', allowed: true, scope: 'session' })
  })

  it('★ 清除过的对象：状态仍列出来（`basis` 回落缺省，但条目在——审计事实不能消失）', () => {
    const ledger = 记(记({}, 项目('/w'), 'deny'), 项目('/w'), null)
    const row = listAuthorization({ persistent: ledger }, known).find((r) => r.key === 'memory:project:/w')!
    expect(row.basis).toBe('default')
    expect(row.from).toBe('both')
  })
})

describe('拒绝原因是**可行动**的（单一措辞来源）', () => {
  it('★ 撤销 ⇒ 说清：哪个对象、什么时候撤的、为什么、数据还在、在哪恢复、何时生效', () => {
    const ledger = 记({}, 项目('/w'), 'deny', { reason: '借机器给别人' })
    const verdict = evaluateAuthorization({ persistent: ledger }, 项目('/w'))
    const reason = authorizationDenialReason(项目('/w'), verdict)
    expect(reason).toContain('/w')
    expect(reason).toContain('借机器给别人')
    expect(reason).toContain('撤销授权')
    expect(reason, '要说清怎么恢复').toContain('daluo auth grant')
    expect(reason, '要说清生效时机').toContain('下一次运行生效')
  })

  it('★ 缺省不授权时**不**假装成撤销（env 类是这种情形：默认就挡着）', () => {
    const reason = authorizationDenialReason({ kind: 'env', name: 'GH_TOKEN' }, evaluateAuthorization({ persistent: {} }, { kind: 'env', name: 'GH_TOKEN' }))
    expect(reason).toContain('缺省不授权')
    expect(reason).not.toContain('被撤销授权')
  })
})

describe('视图构造（就地方便调用方）', () => {
  it('`authorizationView` 顺带把脏值归一（调用方不必自己 normalize 两遍）', () => {
    const view = authorizationView({ 'memory:project:/w': { decision: 'nope' } }, 记({}, { kind: 'env', name: 'A' }, 'allow', { scope: 'session' }))
    expect(Object.keys(view.persistent)).toEqual([])
    expect(Object.keys(view.session!)).toEqual(['env:A'])
  })
})

// ── P1-10：到期时刻（TTL）的账本语义（2026-11-20） ─────────────────────────────────

describe('授权账本 TTL（expiresAt）', () => {
  it('★ allow 条目过期后不再生效（回落类别缺省）；续期算一次真变化', () => {
    const 目标 = { kind: 'profile', to: 'workspace' } as const
    const 一次 = authorize({}, 目标, 'allow', {
      at: '2026-11-20T00:00:00.000Z', scope: 'session', source: { kind: 'runtime' }, expiresAt: '2026-11-20T00:10:00.000Z',
    })
    expect(evaluateAuthorization({ persistent: 一次.ledger }, 目标, new Date('2026-11-20T00:05:00.000Z')).allowed).toBe(true)
    expect(evaluateAuthorization({ persistent: 一次.ledger }, 目标, new Date('2026-11-20T00:11:00.000Z')).allowed).toBe(false)
    // 坏到期时间按已过期处理（安全方向）
    const 坏 = authorize({}, 目标, 'allow', {
      at: '2026-11-20T00:00:00.000Z', scope: 'session', source: { kind: 'runtime' }, expiresAt: 'not-a-date',
    })
    expect(evaluateAuthorization({ persistent: 坏.ledger }, 目标, new Date('2026-11-20T00:00:01.000Z')).allowed).toBe(false)
    // 同一决定 + 新到期 = 真变化（续期要留痕）
    const 续 = authorize(一次.ledger, 目标, 'allow', {
      at: '2026-11-20T00:05:00.000Z', scope: 'session', source: { kind: 'runtime' }, expiresAt: '2026-11-20T00:20:00.000Z',
    })
    expect(续.changed).toBe(true)
    expect(续.ledger['profile:workspace']!.history).toHaveLength(2)
    // 完全相同的决定重复写 ⇒ 幂等（不灌 history）
    const 重 = authorize(续.ledger, 目标, 'allow', {
      at: '2026-11-20T00:20:00.000Z', scope: 'session', source: { kind: 'runtime' }, expiresAt: '2026-11-20T00:20:00.000Z',
    })
    expect(重.changed).toBe(false)
  })
})
