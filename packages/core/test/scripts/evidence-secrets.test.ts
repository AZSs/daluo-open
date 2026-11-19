import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 收集文件, 扫描 } from '../../../../scripts/check-evidence-secrets.ts'

/**
 * issue #62：会话日志（`.daluo/sessions/*.jsonl`）**原样**落工具输出（`cat .env` / `env` / 密钥回显），
 * 而 `check:evidence-secrets` 的扫描根只有 TODO/postmortem/.scratch ⇒ 日志里的凭证一条都查不出。
 * 审计而不是改写：扩扫描根、命中**报告**（不改文件、不影响重放）。
 */
const dirs: string[] = []
async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-evsec-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('证据凭证探针覆盖会话日志（issue #62）', () => {
  it('★ `.daluo/sessions/*.jsonl` 里的 sk- 密钥会被扫出来', async () => {
    const 根 = await tempRoot()
    await mkdir(join(根, '.daluo', 'sessions'), { recursive: true })
    const 日志 = join(根, '.daluo', 'sessions', 's1.jsonl')
    await writeFile(日志, `${JSON.stringify({ type: 'tool/result', output: 'Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz012345' })}\n`, 'utf8')

    const { 文件们, 命中 } = 扫描(根, {})
    expect(文件们.some((f) => f.endsWith('s1.jsonl')), '.daluo/sessions 进扫描面').toBe(true)
    expect(命中.map((h) => h.模式)).toContain('openai-sk')
  })

  it('★ `password=` 形态也会被抓；占位样本不误报', async () => {
    const 根 = await tempRoot()
    await mkdir(join(根, '.daluo', 'sessions'), { recursive: true })
    await writeFile(join(根, '.daluo', 'sessions', 's2.jsonl'), '{"output":"password=hunter2-real-secret"}\n', 'utf8')
    await writeFile(join(根, '.daluo', 'sessions', 's3.jsonl'), '{"output":"sk-xxxxxxxxxxxxxxxxxxxxxxxx 是样例"}\n', 'utf8')
    const { 命中 } = 扫描(根, {})
    expect(命中.some((h) => h.文件.endsWith('s2.jsonl')), 'password= 形态要被抓').toBe(true)
    expect(命中.some((h) => h.文件.endsWith('s3.jsonl')), '占位样例不误报').toBe(false)
    expect(收集文件(根).some((f) => f.endsWith('s3.jsonl'))).toBe(true) // 收集面照旧包含它
  })
})
