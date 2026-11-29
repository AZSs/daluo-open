import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@daluo/cordis'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { normalizePath } from '../../src/agent/path-identity.ts'
import type { Tool } from '../../src/agent/tool.ts'

/** 文件门键归一（S1 的 multiedit 相对路径）：gate/readSet 必须与工具用同一个绝对路径键。 */

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); dirs.length = 0 })

describe('multiedit 相对路径的文件门键', () => {
  it('★ 会话 cwd + 相对 edits[].path ⇒ gate 命中绝对 readSet（旧实现键不一致会误拒）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-path-gate-'))
    dirs.push(dir)
    const file = join(dir, 'a.ts')
    await writeFile(file, 'a\n', 'utf8')
    const 收到: Record<string, unknown>[] = []
    const stub: Tool = {
      name: 'multiedit',
      description: 'stub',
      parameters: {
        type: 'object',
        properties: { edits: { type: 'array', items: { type: 'object' } } },
      },
      readOnly: false,
      pathScoped: true,
      cwdScoped: true,
      fileAccess: { op: 'edit' },
      run: async (input) => { 收到.push(input); return { kind: 'success', output: 'ok' } },
    }
    const reg = new ToolRegistry()
    reg.register(stub)
    const out = await executeCall(
      new Context(), reg,
      { toolCallId: 'c1', toolName: 'multiedit', input: { edits: [{ path: 'a.ts', old_string: 'a', new_string: 'b' }] } },
      new Set([normalizePath('a.ts', dir)]),
      new Map(),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      dir,
    )
    expect(out.output).toBe('ok')
    expect(收到).toHaveLength(1)
  })
})
