/**
 * **事件映射表覆盖闸**（`event-render-coverage` 的 React 版）：
 *   · 契约里的**每一种**事件类型都必须在 `EVENT_RENDER` 里表态（画 / 不画 + 理由）；
 *   · 表里不许有契约外的死条目（事件改名后旧键留着 = 假覆盖）；
 *   · 未识别类型**绝不把原始 type 印到界面上**。
 *
 * 判据对付的是旧页那个真实缺陷（`page.js:3377` 的兜底 `return ev.type`）：用户实测看到两行
 * `session/labels` 与一行 `ask/requested`。这里不切源码文本，而是拿 core 的 `SESSION_EVENT_TYPES`
 * （从 zod 联合派生，单一真相）对账，再拿 `Stream` 的**真输出**验证未知类型不外泄。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SESSION_EVENT_TYPES } from '@daluo/core/internal'

import { Stream } from '../../src/components/Stream.tsx'
import type { Ev } from '../../src/lib/types.ts'
import {
  EVENT_RENDER,
  SPECIAL_DRAW,
  UNKNOWN_EVENT_TEXT,
  renderRule,
  unmappedEventTypes,
} from '../../src/stream/event-render.ts'

const KNOWN: readonly string[] = [...SESSION_EVENT_TYPES].sort()

let seq = 0
function ev(type: string, extra: Record<string, unknown> = {}): Ev {
  seq += 1
  return { type, seq, ts: new Date(Date.UTC(2026, 10, 2, 0, 0, seq)).toISOString(), ...extra }
}

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}

function streamOf(events: Ev[], running = false): string {
  return render(createElement(Stream, { events, pendingUser: null, running, session: 's-1.jsonl' }))
}

/** 每种「元数据过程行」的最小事件载荷（字段名逐条对 core 的 schema，不凭记忆）。 */
const META_FIXTURES: Readonly<Record<string, Record<string, unknown>>> = {
  'goal/set': { objective: '把对话流做对', status: 'active' },
  'goal/cleared': {},
  'compaction/summary': { summary: '（摘要）' },
  'session/branch-summary': { abandoned: { sessionId: 's-old', file: 's-old.jsonl', fromSeq: 42 } },
  'session/imported': { file: 'claude.jsonl', format: 'claude', entries: 12 },
  'session/model-changed': { model: 'deepseek-v4' },
  'working-directory/change': { cwd: '/tmp/ws' },
  'verify/verdict': { verdict: 'verified' },
  'subagent/start': { task: '查一下旧页的折叠口径' },
  'subagent/report': { result: '旧页在下一轮开始才 seal' },
  'workflow/start': { workflowId: 'wf-1', nodes: [{ id: 'a' }, { id: 'b' }] },
  'workflow/end': { workflowId: 'wf-1' },
  'inbox/queued': { placement: 'queued', content: '把这句排到下一轮' },
  'inbox/edited': { content: '改过的排队内容' },
  'inbox/removed': {},
  'inbox/requeued': { placement: 'steering' },
  'team/member': { member: { id: 'mem-1', name: 'web-stream' } },
  'team/task': { task: { id: 'task-6', subject: 'P0 对话流', status: 'in_progress' } },
  'team/task/result': { result: { taskId: 'task-6', status: 'completed', summary: '交付完成', by: 'lead' } },
  'team/message/queued': { message: { senderName: 'lead', targetName: 'web-stream', content: '开工' } },
  'team/message/delivered': { targetId: 'mem-1' },
}

describe('事件映射表：契约里每种类型都表过态', () => {
  it('★ 覆盖 SESSION_EVENT_TYPES 全集（一种没表态即红）', () => {
    expect(unmappedEventTypes(KNOWN)).toEqual([])
  })

  it('★ 表里没有契约外的条目（事件改名后旧键留下 = 假覆盖）', () => {
    const extra = Object.keys(EVENT_RENDER).filter((type) => !KNOWN.includes(type))
    expect(extra, `映射表里有契约外的键：${extra.join(', ')}`).toEqual([])
  })

  it('★ 每条规则都有非空人话理由；`skip` 不许空口说"不画"', () => {
    for (const type of KNOWN) {
      const rule = renderRule(type)
      expect(rule, `${type} 没有规则`).toBeDefined()
      if (rule === undefined) continue
      expect(rule.reason.length, `${type} 的理由太短`).toBeGreaterThan(8)
      expect(rule.reason.trim(), `${type} 的理由是空话`).not.toBe('')
    }
  })

  it('★ `draw` 的形态被结构钉住：特殊呈现 XOR 一行过程文案；`skip` 不许带 meta', () => {
    const bad: string[] = []
    for (const type of KNOWN) {
      const rule = renderRule(type)
      if (rule === undefined) continue
      if (rule.mode === 'skip') {
        if (rule.meta !== undefined) bad.push(`${type}：skip 却带 meta`)
        continue
      }
      if (SPECIAL_DRAW.has(type)) {
        if (rule.meta !== undefined) bad.push(`${type}：特殊呈现不该再给 meta`)
      } else if (typeof rule.meta !== 'function') {
        bad.push(`${type}：draw 但没有呈现实现（既不特殊、也没 meta）`)
      }
    }
    expect(bad).toEqual([])
  })

  it('阳性/阴性对照：检测器真能抓到没表态的新类型（闸自证能失败）', () => {
    expect(unmappedEventTypes(['domain/record-linked']), '虚构的新类型 ⇒ 必须报').toEqual(['domain/record-linked'])
    expect(unmappedEventTypes(['message/user', 'domain/new']), '混进已表态类型 ⇒ 只报新的').toEqual(['domain/new'])
    expect(unmappedEventTypes(['message/user']), '真实类型 ⇒ 不报').toEqual([])
  })
})

describe('未知事件：不把原始 type 露给用户', () => {
  it('★ 未知类型 → 通用提示，输出里没有 `domain/record-linked` 这几个字', () => {
    const html = streamOf([ev('domain/record-linked', { payload: 1 })])
    expect(html).toContain(UNKNOWN_EVENT_TEXT)
    expect(html).not.toContain('domain/record-linked')
  })

  it('★ 未知类型混在正常流里也不外泄（前后消息照画）', () => {
    const html = streamOf([
      ev('message/user', { content: '你好' }),
      ev('domain/record-linked', { payload: 1 }),
      ev('message/assistant', { content: [{ type: 'text', text: '在' }] }),
    ])
    expect(html).toContain('你好')
    expect(html).toContain(UNKNOWN_EVENT_TEXT)
    expect(html).not.toContain('domain/record-linked')
  })
})

describe('不画的事件：显式跳过，既不留行也不露 type', () => {
  it('★ 每个 `skip` 类型单独喂进去，渲染结果为空且不含原始 type', () => {
    const bad: string[] = []
    for (const type of KNOWN) {
      const rule = renderRule(type)
      if (rule === undefined || rule.mode !== 'skip') continue
      const html = streamOf([ev(type)])
      if (html.includes(type)) bad.push(`${type}：把原始 type 画出来了`)
      if (html !== '') bad.push(`${type}：skip 却画出了东西（${html.slice(0, 80)}）`)
    }
    expect(bad).toEqual([])
  })
})

describe('画的元数据事件：映射表的文案就是界面上那行字', () => {
  it('★ 每种 meta 类型都渲染出 `rule.meta(ev)` 的原文（表与渲染同源）', () => {
    const bad: string[] = []
    for (const type of Object.keys(META_FIXTURES)) {
      const rule = renderRule(type)
      expect(rule, `${type} 没有规则`).toBeDefined()
      if (rule === undefined || rule.meta === undefined) {
        bad.push(`${type}：没有 meta 文案`)
        continue
      }
      const event = ev(type, META_FIXTURES[type])
      const expected = rule.meta(event)
      const html = streamOf([event])
      if (!html.includes(expected)) bad.push(`${type}：期望包含「${expected}」，实际 ${html}`)
      if (html.includes(type)) bad.push(`${type}：把原始 type 画出来了`)
    }
    expect(bad).toEqual([])
  })

  it('★ 每种 meta 类型都有 fixture（加新 meta 类型必须同步判据，不许空转）', () => {
    const metaTypes = KNOWN.filter((type) => {
      const rule = renderRule(type)
      return rule !== undefined && rule.mode === 'draw' && rule.meta !== undefined
    })
    expect(metaTypes.sort()).toEqual(Object.keys(META_FIXTURES).sort())
  })
})
