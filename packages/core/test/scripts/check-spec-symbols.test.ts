import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  MIN_受检行,
  判定,
  判定文档,
  查僵尸允许,
  像本仓符号,
  像源码路径,
  取片段,
  收集词表,
  受检文档们,
  读允许表,
  允许表路径,
} from '../../../../scripts/check-spec-symbols.ts'

/**
 * **spec 点名符号闸**：`spec/*.md` 与 `CLAUDE.md` 里，「同一行点了本仓真实存在的源码文件 + 某个
 * 形状独特的符号」时，该符号必须在代码里真的存在。治的是「符号改名/删除后 spec 仍按旧名字指路」。
 *
 * 精度实测（2026-11-11）：受检行 ~600，命中 3 ⇒ 段落级受检面会涨到 83（八成是上游对照记录），
 * 所以受检面刻意窄到「行内有真路径」。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')
const 真词 = new Set(['inspectVerification', 'DEFAULT_VERIFY_PATTERNS'])
const 真路径 = (p: string): boolean => p === 'packages/core/src/index.ts'
const 空 = new Set<string>()
const 查 = (行: string, 允许: ReadonlySet<string> = 空): ReturnType<typeof 判定文档>['违规'] =>
  判定文档('spec/x.md', 行, 真词, 真路径, 允许).违规

describe('spec 点名符号闸', () => {
  it('★ 当前树上干净：spec/ 与 CLAUDE.md 点名的本仓符号都存在', () => {
    const 词 = 收集词表(仓根)
    // 存在性判据必须是**真**文件系统查询：换成 `() => true` 会立刻冒出 55 条（上游对照/
    // 已删模块的行全被当成本仓 spec）—— 这条正是「受检面靠 P1 收窄」的实证
    const 违规 = 判定(受检文档们(仓根), 词, (p) => existsSync(join(仓根, p)), new Set(读允许表(仓根))).违规
    expect(违规, 违规.map((v) => v.detail).join('\n')).toEqual([])
  })

  it('★ 点了不存在的符号 ⇒ 红，且指到 doc:line（这是真实的漂：改名后 spec 没跟上）', () => {
    const 违规 = 查('第一行\n见 `packages/core/src/index.ts` 的 `needsVerificationNew`')
    expect(违规).toHaveLength(1)
    expect(违规[0]?.kind).toBe('unknown-symbol')
    expect(违规[0]?.detail).toContain('spec/x.md:2')
    expect(违规[0]?.detail).toContain('needsVerificationNew')
  })

  it('★ 存在的符号不判（含一行里多个）', () => {
    expect(查('见 `packages/core/src/index.ts` 的 `inspectVerification` 与 `DEFAULT_VERIFY_PATTERNS`')).toEqual([])
  })

  it('★ 行里没有**真实的**源码路径 ⇒ 不看（上游对照/历史记述/已删模块都靠这条排除）', () => {
    // ① 完全没有路径
    expect(查('上游的 `needsVerificationNew` 与我们无关')).toEqual([])
    // ② 有路径但不存在（`claude-reviews-claude.md` 引 claude-code 源码就是这种）
    expect(查('见 `upstream/verificationAgent.ts` 的 `needsVerificationNew`')).toEqual([])
    // ③ `.md` 交叉引用不算源码路径（否则受检面外扩到全仓）
    expect(像源码路径('spec/a2-plan-goal.md')).toBe(false)
    expect(像源码路径('packages/core/src/index.ts')).toBe(true)
  })

  it('★ 形状独特的才算符号（单段词不查，防把 `vitest`/`pyarrow`/`unshare` 判红）', () => {
    expect(像本仓符号('vitest')).toBe(false)
    expect(像本仓符号('unshare')).toBe(false)
    expect(像本仓符号('inspectVerification')).toBe(true)
    expect(像本仓符号('SessionEvent')).toBe(true)
    expect(像本仓符号('DEFAULT_VERIFY_PATTERNS')).toBe(true)
    expect(查('见 `packages/core/src/index.ts` 的 `vitest` 跑法')).toEqual([])
  })

  it('★ 允许表能豁免外部符号（Node 的 `PassThrough`），但符号进了代码就成僵尸 ⇒ 红', () => {
    expect(查('见 `packages/core/src/index.ts` 的 `PassThrough`', new Set(['PassThrough']))).toEqual([])
    // 双向穷尽：允许表只能装「本仓确实没有」的符号
    expect(查僵尸允许(['PassThrough'], 真词)).toEqual([])
    const 僵尸 = 查僵尸允许(['PassThrough', 'inspectVerification'], 真词)
    expect(僵尸).toHaveLength(1)
    expect(僵尸[0]?.detail).toContain('inspectVerification')
    expect(允许表路径).toBe('scripts/spec-symbols-allow.json')
  })

  it('★ 反引号片段不跨行（跨行的行内代码不该被当成点名）；三反引号围栏不算', () => {
    expect(取片段('见 `packages/core/src/index.ts`')).toEqual(['packages/core/src/index.ts'])
    expect(取片段('`前半\n后半`')).toEqual([])
    expect(取片段('```ts')).toEqual([])
  })

  it('★ 扫描面塌陷 ⇒ 闸门自身失效（不是「没有问题」）', () => {
    const r = 判定([{ 文件: 'spec/x.md', 文本: '没有可查的行' }], 真词, 真路径, 空)
    expect(r.违规).toHaveLength(1)
    expect(r.违规[0]?.kind).toBe('low-surface')
    expect(r.受检行).toBeLessThan(MIN_受检行)
  })

  it('★ 允许表缺文件/坏 JSON ⇒ 空表，不抛（夹具里没有这份文件）', () => {
    expect(读允许表(join(仓根, 'no-such-dir'))).toEqual([])
  })

  it('★ 词表口径要覆盖仓根配置文件（`vitest.config.ts` 里的旋钮曾被我判成不存在）', () => {
    const 词 = 收集词表(仓根)
    expect(词.has('DALUO_TEST_MAX_WORKERS')).toBe(true)
    expect(readFileSync(join(仓根, 'vitest.config.ts'), 'utf8')).toContain('DALUO_TEST_MAX_WORKERS')
  })
})
