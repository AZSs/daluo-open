import { describe, expect, it } from 'vitest'

import { parseWatchData, parseWatchFrame } from '../../src/watch/frames.ts'

/**
 * `/watch` 帧解析的判据。帧形状的唯一真相是服务端（`packages/server/src/server.ts:2424-2507`）：
 * - `ready`：`{kind,seq,taskId,mode,dirs,truncated,ignores}`（`server.ts:2478`）；
 * - `change`：`{kind:'change',event:{seq,taskId,path,kind,at}}`（`server.ts:2461-2463` + core 的
 *   `文件变更`，`packages/core/src/workspace/watch.ts:19-32`）；
 * - `gap`：`{kind:'gap',seq}`（起点滑出窗口 / 跨订阅旧游标 / 背压丢过帧，`server.ts:2466-2468/2484-2486`）；
 * - 心跳是 SSE 注释行（`server.ts:2487`），EventSource 不会交成 message。
 *
 * 口径：认不出的 kind / 形状根本不对 ⇒ `null`；字段缺失按服务端默认语义补（不猜、不画 undefined）。
 */
describe('watch 帧解析：三种帧', () => {
  it('★ ready：水位/监听模式原样解析（truncated 只有严格 true 才算）', () => {
    expect(
      parseWatchData(
        JSON.stringify({
          kind: 'ready',
          seq: 7,
          taskId: 's1',
          mode: '逐目录',
          dirs: 1024,
          truncated: true,
          ignores: ['.git', 'node_modules'],
        }),
      ),
    ).toEqual({
      kind: 'ready',
      seq: 7,
      taskId: 's1',
      mode: '逐目录',
      dirs: 1024,
      truncated: true,
      ignores: ['.git', 'node_modules'],
    })
    expect(parseWatchData(JSON.stringify({ kind: 'ready', seq: 1, truncated: 'true' }))).toEqual({
      kind: 'ready',
      seq: 1,
      taskId: '',
      mode: '',
      dirs: 0,
      truncated: false,
      ignores: [],
    })
  })

  it('★ change：event 四件套保留；kind 只有 unlink 才是 unlink，怪 kind 归 change', () => {
    const frame = parseWatchFrame({
      kind: 'change',
      event: { seq: 3, taskId: 's1', path: 'src/a.ts', kind: 'unlink', at: 123 },
    })
    expect(frame).toEqual({
      kind: 'change',
      event: { seq: 3, taskId: 's1', path: 'src/a.ts', kind: 'unlink', at: 123 },
    })
    expect(parseWatchFrame({ kind: 'change', event: { path: 'a.ts', kind: 'whatever' } })).toEqual({
      kind: 'change',
      event: { seq: 0, taskId: '', path: 'a.ts', kind: 'change', at: 0 },
    })
  })

  it('★ change：path 缺/不是字符串 ⇒ 一律当 `""`（平台给不出名字的保守档，不许丢帧）', () => {
    expect(parseWatchFrame({ kind: 'change', event: {} })).toEqual({
      kind: 'change',
      event: { seq: 0, taskId: '', path: '', kind: 'change', at: 0 },
    })
  })

  it('★ gap：seq 0 是合法值（背压丢弃后补的那条），不许当坏帧丢掉', () => {
    expect(parseWatchFrame({ kind: 'gap', seq: 0 })).toEqual({ kind: 'gap', seq: 0 })
    expect(parseWatchFrame({ kind: 'gap' })).toEqual({ kind: 'gap', seq: 0 })
  })
})

describe('watch 帧解析：坏输入一律丢弃（不猜）', () => {
  it('★ 坏 JSON / 非对象 / 未知 kind ⇒ null', () => {
    expect(parseWatchData('not json')).toBeNull()
    expect(parseWatchData('null')).toBeNull()
    expect(parseWatchData('42')).toBeNull()
    expect(parseWatchData('"ready"')).toBeNull()
    expect(parseWatchData(JSON.stringify({ kind: 'hello' }))).toBeNull()
    expect(parseWatchData(JSON.stringify({ seq: 1 }))).toBeNull()
  })

  it('★ change 没有 event / event 不是对象 ⇒ null（不是「一条空变更」）', () => {
    expect(parseWatchFrame({ kind: 'change' })).toBeNull()
    expect(parseWatchFrame({ kind: 'change', event: 'x' })).toBeNull()
    expect(parseWatchFrame({ kind: 'change', event: null })).toBeNull()
  })

  it('★ ignores 只留字符串（坏项过滤掉，不把对象画进提示）', () => {
    expect(parseWatchFrame({ kind: 'ready', ignores: ['.git', 7, { a: 1 }, null] })?.kind).toBe('ready')
    const frame = parseWatchFrame({ kind: 'ready', ignores: ['.git', 7, { a: 1 }] })
    expect(frame !== null && frame.kind === 'ready' ? frame.ignores : null).toEqual(['.git'])
  })
})
