import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseCliArgs, resolveResumeTarget } from '../src/args.ts'

/**
 * CLI 参数解析（spec/agent-complete.md G5/G6）：命令 + 选项 + 位置参数。
 *
 * 此前 `const prompt = args[1]` 假设位置参数必在第二位——加 `--resume`/`--stream` 后
 * 该假设失效（`daluo run --stream "问"` 会把 `--stream` 当 prompt）。抽成显式解析根治。
 */

describe('parseCliArgs', () => {
  it('命令 + 裸位置参数', () => {
    const a = parseCliArgs(['run', '写个测试'])
    expect(a.command).toBe('run')
    expect(a.positional).toEqual(['写个测试'])
    expect(a.flags.size).toBe(0)
  })

  it('选项与位置参数任意顺序（G6 修复点）', () => {
    expect(parseCliArgs(['run', '--stream', '写个测试']).positional).toEqual(['写个测试'])
    expect(parseCliArgs(['run', '写个测试', '--stream']).positional).toEqual(['写个测试'])
    expect(parseCliArgs(['run', '--stream', '写个测试']).flags.has('stream')).toBe(true)
  })

  it('带值选项（--resume <log>）', () => {
    const a = parseCliArgs(['chat', '--resume', 's-1.jsonl'])
    expect(a.options.get('resume')).toBe('s-1.jsonl')
    expect(a.positional).toEqual([]) // 值不落入位置参数
  })

  it('带值选项在位置参数之间', () => {
    const a = parseCliArgs(['run', '--resume', 's-1.jsonl', '问题'])
    expect(a.options.get('resume')).toBe('s-1.jsonl')
    expect(a.positional).toEqual(['问题'])
  })

  it('--no-<flag> 形式记为否定（G6: --no-stream 关闭默认流式）', () => {
    const a = parseCliArgs(['chat', '--no-stream'])
    expect(a.flags.has('no-stream')).toBe(true)
    expect(a.flags.has('stream')).toBe(false)
  })

  it('无命令 → command undefined', () => {
    expect(parseCliArgs([]).command).toBeUndefined()
  })

  it('多词 prompt 需引号（单参数）——不被拆分', () => {
    expect(parseCliArgs(['run', '写个 测试']).positional).toEqual(['写个 测试'])
  })

  it('未知选项当 flag 收（不误判为位置参数）', () => {
    const a = parseCliArgs(['run', '--verbose', '问题'])
    expect(a.flags.has('verbose')).toBe(true)
    expect(a.positional).toEqual(['问题'])
  })
})

describe('resolveResumeTarget（G5: 路径或会话名都能续跑）', () => {
  it('绝对/相对路径 → 原样（含 .jsonl）', () => {
    expect(resolveResumeTarget('/a/b/s-1.jsonl', '/cwd')).toBe('/a/b/s-1.jsonl')
    expect(resolveResumeTarget('./s-1.jsonl', '/cwd')).toBe('./s-1.jsonl')
  })

  it('裸文件名 → 补 .daluo/sessions 前缀（ls 输出的 basename 可直接用）', () => {
    // 用 join 构造期望：resolveResumeTarget 走 path.join，产物是平台原生分隔符（Windows 反斜杠）
    expect(resolveResumeTarget('s-1.jsonl', '/cwd')).toBe(join('/cwd', '.daluo', 'sessions', 's-1.jsonl'))
  })

  it('含目录分隔符的相对路径 → 原样（视为路径而非会话名）', () => {
    expect(resolveResumeTarget('.daluo/sessions/s-1.jsonl', '/cwd')).toBe('.daluo/sessions/s-1.jsonl')
  })
})
