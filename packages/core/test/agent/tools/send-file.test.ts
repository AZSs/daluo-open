import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SEND_FILE_MAX_BYTES, sendFileTool, 文件大小文本 } from '../../../src/agent/tools/send-file.ts'
import { openFileTool } from '../../../src/agent/tools/open-file.ts'
import { 界面交付流 } from '../../../src/agent/interface-requests.ts'

/**
 * `send_file`（`T-02`，对齐 CC 的 SendUserFile）：把产物**交付给用户**。
 *
 * 钉五件事：①结构化请求带绝对路径/相对路径/大小；②不返回文件内容；③越界/非普通文件/不存在/超限
 * **逐条 fail loud**；④没有界面订阅 ⇒ 报错（不假装已交付）；⑤结果里的路径与大小是**给人看的**。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-send-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  界面交付流().reset()
})

/** 假通道：记下请求，`有界面` 决定「有没有订阅者」。 */
function 假通道(有界面 = true, 收到?: (req: unknown) => void) {
  return {
    打开文件: () => 有界面,
    交付文件: (req: unknown) => { 收到?.(req); return 有界面 },
  }
}

describe('send_file：结构化交付请求', () => {
  it('★ 发的是绝对路径 + 相对路径 + 大小；结果**不包含文件内容**', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'r.md'), '# 报告\n很长的正文不该出现在结果里\n', 'utf8')
    const 请求s: { path: string; 相对路径?: string; 大小?: number }[] = []
    const r = await sendFileTool.run({ path: 'r.md', cwd: dir, 界面请求通道: 假通道(true, (q) => 请求s.push(q as never)) })
    expect(r.kind).toBe('success')
    expect(请求s).toHaveLength(1)
    expect(请求s[0]!.path).toBe(join(dir, 'r.md'))
    expect(请求s[0]!.相对路径).toBe('r.md')
    expect(请求s[0]!.大小).toBeGreaterThan(0)
    const 正文 = r.kind === 'success' ? String(r.output) : ''
    expect(正文).toContain('已交付：r.md')
    expect(正文, '要给出大小').toMatch(/\d+(\.\d)? (B|KB|MB)/)
    expect(正文, '不返回内容').not.toContain('很长的正文')
    // **不许说「用户已收到」**：Web 的订阅是进程级常驻的，页面没连上时只是排队（审查 P1）
    expect(正文, '只说「交给界面」').toContain('已交给界面')
    expect(正文).not.toMatch(/用户(已收到|可预览|已经拿到)/)
  })

  it('★ 大文件也照发（只要没超上限）：大小如实', async () => {
    const dir = await tempDir()
    const p = join(dir, 'big.bin')
    await writeFile(p, '', 'utf8')
    await truncate(p, 3 * 1024 * 1024)
    const 请求s: { 大小?: number }[] = []
    const r = await sendFileTool.run({ path: p, cwd: dir, 界面请求通道: 假通道(true, (q) => 请求s.push(q as never)) })
    expect(r.kind).toBe('success')
    expect(请求s[0]!.大小).toBe(3 * 1024 * 1024)
    expect(r.kind === 'success' ? String(r.output) : '').toContain('3.0 MB')
  })
})

describe('send_file：逐条 fail loud（不静默、不假装）', () => {
  const 跑 = async (input: Record<string, unknown>) => sendFileTool.run(input as never)

  it('★ 工作区外 ⇒ 报错并说清可及根', async () => {
    const dir = await tempDir()
    const 外 = await tempDir()
    await writeFile(join(外, 'x.txt'), 'x', 'utf8')
    const r = await 跑({ path: join(外, 'x.txt'), cwd: dir, 界面请求通道: 假通道() })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('不在会话工作目录内')
  })

  it('★ 不存在 ⇒ 报错（不是「已交付」）', async () => {
    const dir = await tempDir()
    const r = await 跑({ path: 'nope.md', cwd: dir, 界面请求通道: 假通道() })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('不存在或不可读')
  })

  it('★ 目录 ⇒ 报错（只交付普通文件）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'sub'), { recursive: true })
    const r = await 跑({ path: 'sub', cwd: dir, 界面请求通道: 假通道() })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('不是普通文件')
  })

  it('★ 超过上限 ⇒ 报错并给出真实大小与上限（不乱发）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'huge.bin')
    await writeFile(p, '', 'utf8')
    await truncate(p, SEND_FILE_MAX_BYTES + 1)
    const 请求s: unknown[] = []
    const r = await 跑({ path: p, cwd: dir, 界面请求通道: 假通道(true, (q) => 请求s.push(q)) })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('太大')
    expect(请求s, '超限不发出请求').toHaveLength(0)
  })

  it('★ 没有界面订阅 ⇒ 报错，并告诉用户产物在哪（不假装已交付）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'x.txt'), 'x', 'utf8')
    const r = await 跑({ path: 'x.txt', cwd: dir, 界面请求通道: 假通道(false) })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('没有界面在听')
    expect(r.kind === 'error' ? r.message : '').toContain('x.txt')
  })

  it('★ headless：连通道都没有 ⇒ 明说「没有可交付文件的界面」', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'x.txt'), 'x', 'utf8')
    const r = await 跑({ path: 'x.txt', cwd: dir })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('没有可交付文件的界面')
  })
})

describe('send_file：接线与元数据', () => {
  it('★ 真流程：走真通道 + 真订阅者，订阅方拿到的就是这份请求', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'out.csv'), 'a,b\n', 'utf8')
    const 收到: unknown[] = []
    const 退订 = 界面交付流().订阅((req) => 收到.push(req))
    try {
      const { 建界面请求通道 } = await import('../../../src/agent/interface-requests.ts')
      const 通道 = 建界面请求通道('call-1', join(dir, 's.jsonl'))
      const r = await sendFileTool.run({ path: 'out.csv', cwd: dir, 界面请求通道: 通道 })
      expect(r.kind).toBe('success')
      expect(收到).toHaveLength(1)
      expect(收到[0]).toMatchObject({ requestId: 'call-1', 相对路径: 'out.csv' })
    } finally {
      退订()
    }
  })

  it('★ 元数据：只读 + 受路径闸约束 + 有 UI 请求（装配方据此注入通道）', () => {
    expect(sendFileTool.readOnly, '它不改世界').toBe(true)
    expect(sendFileTool.pathScoped).toBe(true)
    expect(sendFileTool.uiRequest).toBe(true)
    expect(sendFileTool.present?.({ path: 'x' })?.title ?? '').toContain('交付文件')
  })

  it('★ `文件大小文本`：三档都对人友好', () => {
    expect(文件大小文本(512)).toBe('512 B')
    expect(文件大小文本(2048)).toBe('2.0 KB')
    expect(文件大小文本(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(文件大小文本(Number.NaN)).toBe('未知大小')
  })
})


/** 第二轮审查 P1-1：上限必须与 Web 的 `/file/raw`（16 MiB）对齐，否则「交付成功但下载必 413」。 */
describe('上限与下载能力对齐', () => {
  it('★ 上限 = 16 MiB（与 `MAX_RAW_BYTES` 同一个数）', async () => {
    expect(SEND_FILE_MAX_BYTES).toBe(16 * 1024 * 1024)
  })
})

// **`open_file` / `send_file` 对抗性测试**（`U-20`，2026-11-27）：重点探**路径边界**——
// 这两个工具把内容交给界面去读/下载，所以「能交付到工作区外」就是越界。
describe('[AC-39] 界面请求面：软链不许绕过工作区边界（U-20）', () => {
  const 建 = async (): Promise<{ dir: string; 外: string }> => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-of-'))
    const 外 = await mkdtemp(join(tmpdir(), 'daluo-outside-'))
    await writeFile(join(dir, 'in.txt'), 'ok')
    await writeFile(join(外, 'secret.txt'), 'SECRET')
    await symlink(join(外, 'secret.txt'), join(dir, 'link-out.txt'))
    await symlink(外, join(dir, 'link-dir'))
    return { dir, 外 }
  }
  const 通道 = { 打开文件: () => true, 交付文件: () => true }

  it('★ 工作区内文件放行（正控）', async () => {
    const { dir } = await 建()
    const r = await sendFileTool.run({ path: 'in.txt', cwd: dir, 界面请求通道: 通道 } as never)
    expect(r.kind).toBe('success')
  })

  it('★ **软链指到工作区外** ⇒ 拒（`isWithinDir` 必须解析软链，不能只比字面路径）', async () => {
    const { dir } = await 建()
    for (const p of ['link-out.txt', 'link-dir/secret.txt']) {
      for (const tool of [sendFileTool, openFileTool]) {
        const r = await tool.run({ path: p, cwd: dir, 界面请求通道: 通道 } as never)
        expect(r.kind, `${tool.name} 放行了 ${p}`).toBe('error')
        if (r.kind === 'error') expect(r.message).toContain('不在会话工作目录内')
      }
    }
  })

  it('★ 绝对路径越界 ⇒ 拒', async () => {
    const { dir } = await 建()
    const r = await sendFileTool.run({ path: '/etc/passwd', cwd: dir, 界面请求通道: 通道 } as never)
    expect(r.kind).toBe('error')
  })

  it('★ 没有界面通道 ⇒ 报错并指路（不假装已交付）', async () => {
    const { dir } = await 建()
    const r = await sendFileTool.run({ path: 'in.txt', cwd: dir } as never)
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('没有')
  })
})
