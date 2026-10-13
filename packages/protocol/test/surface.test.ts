import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  buildProtocolSnapshot, computeProtocolSurface, diffProtocolSurface, readHeadProtocolSnapshot,
  readProtocolSnapshot,
} from '../../../scripts/protocol-surface.ts'

/**
 * **冻结的线上契约：只增不改**（`TODO.md` 的 `G3-33`；`spec/framed-transport.md` 演进节）。
 *
 * 与 `core/test/api-surface.test.ts` 的区别（**两个不同的问题，两张不同的判据**）：
 * 那份管「策展面有没有变」（改名 / 增删都留一次可评审 diff）；**本文件管兼容性方向** ——
 * 协议包喂给**别的进程**，**删一个字段、改一个常量值、改一个函数签名**都是破坏性变更，
 * 而「加一个可选字段 / 加一条新消息」不是。
 *
 * **棘轮怎么钉**（同 `check-source-budget` 的 P3）：拿 **`HEAD` 那一版快照**与**当前代码**比 ——
 * 改代码 + 顺手更新快照**绕不过去**。破坏性变更无处可藏；要改契约就得**加新字段/新类型**。
 */

const protocolSrc = join(import.meta.dirname, '..', 'src')

describe('协议面：冻结 + 只增不改（G3-33）', () => {
  it('★ 工作区快照与当前代码一致（漂移必须是一次可评审 diff：`npm run protocol:surface`）', () => {
    const actual = buildProtocolSnapshot()
    const committed = readProtocolSnapshot()
    const { breaking, additive } = diffProtocolSurface(committed.exports, actual.exports)
    expect(
      [...breaking, ...additive],
      '协议面与快照不一致。若是有意的：跑 `npm run protocol:surface` 更新快照，并把这次 diff 写进提交说明。',
    ).toEqual([])
    expect(actual.count).toBe(committed.count)
  }, 30_000) // 显式放宽：本用例起一次 TS compiler

  it('★ **只增不改**：相对 HEAD 那一版没有破坏性变更（新增允许）', () => {
    const head = readHeadProtocolSnapshot()
    if (head === undefined) return // 首次引入 / 无 git：跳过（快照与代码的一致性已由上一条钉住）
    const { breaking, additive } = diffProtocolSurface(head.exports, computeProtocolSurface())
    expect(
      breaking,
      `协议面出现了 **破坏性** 变更（${breaking.length} 处）——协议包喂给别的进程，删字段/改常量/改签名都会打断对端。\n`
        + `${breaking.join('\n')}\n`
        + '要改契约就**加**新字段（可选）/ 新消息类型 / 新常量，别改旧的；确需破坏 => 那是新的协议版本（PROTOCOL_VERSION + 新类型），不是改这一个文件。',
    ).toEqual([])
    // 新增是允许的，但必须显式更新快照（上一条会盯着）
    expect(Array.isArray(additive)).toBe(true)
  }, 30_000)

  it('★ 闸自证：删导出 / 改常量值 / 成员消失或改签名 ⇒ **各命中**；加可选成员 ⇒ 不算破坏', () => {
    const base = computeProtocolSurface()
    const 删 = base.filter((e) => e.name !== 'ClientRequest')
    expect(diffProtocolSurface(base, 删).breaking.join('\n')).toContain('删除导出：ClientRequest')

    const 改常量 = base.map((e) => (e.name === 'PROTOCOL_VERSION' ? { ...e, value: 2 } : e))
    expect(diffProtocolSurface(base, 改常量).breaking.join('\n')).toContain('常量值变化：PROTOCOL_VERSION 1 → 2')

    const 删成员 = base.map((e) => {
      if (e.name !== 'ClientRequest' || e.members === undefined) return e
      const { path: _drop, ...rest } = e.members
      return { ...e, members: rest }
    })
    expect(diffProtocolSurface(base, 删成员).breaking.join('\n')).toContain('成员消失：ClientRequest.path')

    const 改签名 = base.map((e) => (e.name === 'createClient' ? { ...e, signature: '(x: number) => unknown' } : e))
    expect(diffProtocolSurface(base, 改签名).breaking.join('\n')).toContain('值侧签名变化：createClient')

    const 加成员 = base.map((e) => {
      if (e.name !== 'ClientRequest' || e.members === undefined) return e
      return { ...e, members: { ...e.members, traceId: '?: string' } }
    })
    const 加 = diffProtocolSurface(base, 加成员)
    expect(加.breaking).toEqual([]) // ★ 加**可选**字段不是破坏性变更
    expect(加.additive.join('\n')).toContain('新可选成员：ClientRequest.traceId')

    // ★ 加**必填**字段则是破坏性的（对端不填就解析失败）——「只增不改」的「增」= **向后兼容地**增
    const 加必填 = base.map((e) => {
      if (e.name !== 'ClientRequest' || e.members === undefined) return e
      return { ...e, members: { ...e.members, traceId: ': string' } }
    })
    expect(diffProtocolSurface(base, 加必填).breaking.join('\n')).toContain('新**必填**成员：ClientRequest.traceId')
  })

  it('★ 快照真的覆盖了**类型与常量**（不是一张空表）', () => {
    const snap = buildProtocolSnapshot()
    expect(snap.count).toBeGreaterThanOrEqual(30)
    const byName = new Map(snap.exports.map((e) => [e.name, e]))
    // 常量值进快照（帧上限那种算术常量也要算出来）
    expect(byName.get('PROTOCOL_VERSION')?.value).toBe(1)
    expect(byName.get('FRAME_HEADER_LENGTH')?.value).toBe(4)
    expect(byName.get('DEFAULT_MAX_FRAME_LENGTH')?.value).toBe(16 * 1024 * 1024)
    // 消息形状进快照（含可选性）
    expect(byName.get('ClientRequest')?.members).toMatchObject({
      type: ": 'request'", id: ': string', method: ': string', path: ': string',
      headers: '?: Record<string, string>', body: '?: string',
    })
    // 联合类型：各成分进快照（加一条新消息 = 加一个成分，不是改旧的）
    expect(Object.keys(byName.get('ClientMessage')?.members ?? {})).toEqual(['ClientHello', 'ClientRequest', 'ClientCancel'])
  })

  it('★ 协议包**不 import 内部实现**（零依赖、子路径不许深引）', () => {
    const importRe = /(?:from|import)\s+['"]([^'"]+)['"]/g
    const offenders: string[] = []
    for (const file of readdirSync(protocolSrc).filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(join(protocolSrc, file), 'utf8')
      for (const match of text.matchAll(importRe)) {
        const spec = match[1]!
        // 只许包内相对（`./x.ts`）；`@daluo/*`（内部实现）与跳出包的相对路径（`../`）都不许
        if (spec.startsWith('@daluo/') || spec.startsWith('../')) offenders.push(`${file} → ${spec}`)
      }
    }
    expect(offenders, `协议包必须零依赖、不认识 daluo 内部：\n${offenders.join('\n')}`).toEqual([])
    // 零依赖的另一半：package.json 的 exports 只公开根（子路径深引由架构闸 P3 兜，这里再钉一次形状）
    const pkg = JSON.parse(readFileSync(join(protocolSrc, '..', 'package.json'), 'utf8')) as {
      exports: Record<string, string>
      dependencies?: Record<string, string>
    }
    expect(Object.keys(pkg.exports)).toEqual(['.', './package.json'])
    expect(pkg.dependencies ?? {}).toEqual({})
  })
})
