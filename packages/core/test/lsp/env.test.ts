import { describe, expect, it } from 'vitest'
import { parseLspServersEnv } from '../../src/lsp/env.ts'

/** DALUO_LSP_SERVERS 解析（spec/c3-lsp.md 演进）：宽松——缺省/坏值/非法 item → undefined，合法 → configs。 */

describe('parseLspServersEnv', () => {
  it('缺省 → undefined（特性关）', () => {
    expect(parseLspServersEnv({})).toBeUndefined()
    expect(parseLspServersEnv({ DALUO_LSP_SERVERS: '' })).toBeUndefined()
    expect(parseLspServersEnv({ DALUO_LSP_SERVERS: '   ' })).toBeUndefined()
  })

  it('坏 JSON / 非数组 → undefined', () => {
    expect(parseLspServersEnv({ DALUO_LSP_SERVERS: '{oops' })).toBeUndefined()
    expect(parseLspServersEnv({ DALUO_LSP_SERVERS: '{"a":1}' })).toBeUndefined()
  })

  it('合法空数组 "[]" → []（空但有效）', () => {
    expect(parseLspServersEnv({ DALUO_LSP_SERVERS: '[]' })).toEqual([])
  })

  it('合法数组 → configs（command 必填，args/extensions 可选）', () => {
    const out = parseLspServersEnv({
      DALUO_LSP_SERVERS: JSON.stringify([
        { command: 'ts-ls', args: ['--stdio'], extensions: ['.ts'] },
        { command: '/usr/bin/pylsp' },
      ]),
    })
    expect(out).toEqual([
      { command: 'ts-ls', args: ['--stdio'], extensions: ['.ts'] },
      { command: '/usr/bin/pylsp' },
    ])
  })

  it('item 缺 command → undefined（整段放弃，防半配 server）', () => {
    expect(
      parseLspServersEnv({
        DALUO_LSP_SERVERS: JSON.stringify([{ command: 'ok' }, { extensions: ['.ts'] }]),
      }),
    ).toBeUndefined()
  })

  it('未知键忽略（不报错）', () => {
    const out = parseLspServersEnv({
      DALUO_LSP_SERVERS: JSON.stringify([{ command: 'x', rootUri: '/tmp', extra: 1 }]),
    })
    expect(out).toEqual([{ command: 'x' }])
  })
})
