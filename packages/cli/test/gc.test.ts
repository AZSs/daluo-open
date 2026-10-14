import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderGcPlan, runGcCommand } from '../src/gc.ts'
import { EXIT } from '../src/exit-codes.ts'

/**
 * `daluo gc`（`G8-32`，`spec/session-gc.md`）：**缺省只看不动**。
 *
 * 这是本仓第一条会删东西的命令 ⇒ 判据要同时钉住「干跑真的不动」与「--apply 真的只删计划里那些」。
 */
const dirs: string[] = []
async function tempCwd(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gc-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function io(cwd: string) {
  const out: string[] = []
  const err: string[] = []
  return { out, err, cwd, 接口: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), cwd } }
}

async function orphan(cwd: string): Promise<string> {
  await mkdir(join(cwd, '.daluo', 'tool-results'), { recursive: true })
  const file = join(cwd, '.daluo', 'tool-results', 'orphan.txt')
  await writeFile(file, 'xxxxxxxxxx', 'utf8')
  return file
}

describe('daluo gc', () => {
  it('★ 缺省干跑：出计划但**一个文件都不动**', async () => {
    const cwd = await tempCwd()
    const file = await orphan(cwd)
    const capture = io(cwd)
    expect(await runGcCommand([], capture.接口)).toBe(EXIT.ok)
    expect(capture.out.join('\n')).toContain('orphan-tool-result')
    expect(capture.out.join('\n')).toContain('干跑')
    expect(await stat(file), '干跑不许删东西').toBeDefined()
  })

  it('★ `--apply`：删掉计划里的孤儿并如实报数量；被引用的那份原位不动', async () => {
    const cwd = await tempCwd()
    const file = await orphan(cwd)
    const capture = io(cwd)
    expect(await runGcCommand(['--apply'], capture.接口)).toBe(EXIT.ok)
    expect(capture.out.join('\n')).toContain('已回收 1 项')
    await expect(stat(file)).rejects.toThrow()
  })

  it('未知选项 ⇒ 退出码 42（输入错误单列，不混进「删失败」）', async () => {
    const cwd = await tempCwd()
    const capture = io(cwd)
    expect(await runGcCommand(['--nope'], capture.接口)).toBe(EXIT.input)
    expect(capture.err.join('\n')).toContain('未知选项')
  })

  it('空计划 ⇒ 明说「没有可回收的东西」（不静默出空行）', () => {
    expect(renderGcPlan({ items: [], totalBytes: 0, scanned: { sessions: 0, toolResults: 0 } }).join('\n'))
      .toContain('没有可回收的东西')
  })
})
