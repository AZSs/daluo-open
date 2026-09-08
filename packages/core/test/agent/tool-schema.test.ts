import { describe, expect, it } from 'vitest'

import { parametersToZod } from '../../src/agent/tool-schema.ts'
import { readFileTool, writeFileTool, bashTool } from '../../src/agent/tools/index.ts'

/** tool.parameters（JSON schema）→ zod 校验器（spec/tools.md 校验收敛：唯一来源喂 LLM + 校验）。 */

describe('parametersToZod', () => {
  it('read_file 合法 input 通过、缺 path 拒', () => {
    const schema = parametersToZod(readFileTool.parameters)
    expect(schema.safeParse({ path: '/a.txt' }).success).toBe(true)
    expect(schema.safeParse({}).success).toBe(false)
    expect(schema.safeParse({ path: 123 }).success).toBe(false)
  })

  it('write_file content 空串合法、缺 content 拒', () => {
    const schema = parametersToZod(writeFileTool.parameters)
    expect(schema.safeParse({ path: '/a', content: '' }).success).toBe(true)
    expect(schema.safeParse({ path: '/a' }).success).toBe(false)
  })

  it('bash command 必需；多余 key 放行（宽松）', () => {
    const schema = parametersToZod(bashTool.parameters)
    expect(schema.safeParse({ command: 'ls' }).success).toBe(true)
    expect(schema.safeParse({}).success).toBe(false)
    // 宽松：非 required 的额外键不拒（LLM 可能多传）
    expect(schema.safeParse({ command: 'ls', extra: 'x' }).success).toBe(true)
  })

  it('bash timeoutMs minimum:100 enforce（自审补：原只校验 type 丢约束）', () => {
    const schema = parametersToZod(bashTool.parameters)
    expect(schema.safeParse({ command: 'ls', timeoutMs: 200 }).success).toBe(true) // 合法
    expect(schema.safeParse({ command: 'ls', timeoutMs: 50 }).success).toBe(false) // < minimum 拒
  })
})
