import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { setupSession } from '../src/cli-shared.ts'

/**
 * 项目规范的**装配侧**（`spec/system-prompt.md` 决策 6）：`setupSession` 要在会话建立时
 * 从 cwd 读一次并放进 `s.projectDocs`，四个入口（run/chat/tui/mcp-agent）与 server 再把它传给 runner。
 *
 * 为什么单测这条：加载器本身有纯函数判据、core 有「真发出去的 system 含规范」的端到端判据，
 * 但**「CLI 到底有没有真的读、真的传」**是第三段接线——不钉住就会出现「两头都对、中间没接」
 * （本仓踩过：`gitStatus` 接缝曾经只有声明与消费、没有生产者）。
 */

const dirs: string[] = []
async function tempDir(prefix = 'daluo-pdasm-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

const CREDS = { DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }

describe('项目规范的装配侧（setupSession）', () => {
  it('★ cwd 里的 CLAUDE.md 会被读进来（这是「必须读项目规范」那条的实现）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'CLAUDE.md'), '本仓铁律：提交前跑 npm run check\n', 'utf8')
    const s = await setupSession({ cwd, sessionId: 'p1', env: { ...CREDS } })
    try {
      // 用 some 而不是 [0]：用户级 ~/.claude/CLAUDE.md 在本机可能也存在（那也算读到，不该让判据随机器变）
      expect(
        s.projectDocs?.docs.some((d) => d.content.includes('本仓铁律：提交前跑 npm run check')),
        `实际读到：${JSON.stringify(s.projectDocs?.docs.map((d) => d.path))}`,
      ).toBe(true)
    } finally {
      await s.assembly.close()
    }
  }, 60_000)

  it('★ 两处都不写 ⇒ undefined（零回归）——用 `DALUO_PROJECT_DOCS=off` 做确定性对照', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, 'AGENTS.md'), '不该被读到\n', 'utf8')
    const s = await setupSession({ cwd, sessionId: 'p2', env: { ...CREDS, DALUO_PROJECT_DOCS: 'off' } })
    try {
      expect(s.projectDocs).toBeUndefined()
    } finally {
      await s.assembly.close()
    }
  }, 60_000)
})


describe('四级装配：从子目录启动', () => {
  it('[AC-3] ★ 仓根到 cwd 逐层都在（远→近），rules 也在正确位置', async () => {
    const root = await tempDir()
    const web = join(root, 'apps', 'web')
    await mkdir(join(root, '.claude', 'rules'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true }) // 判界基准 = git 根（非 git 时退化成 cwd）
    await mkdir(web, { recursive: true })
    await writeFile(join(root, 'CLAUDE.md'), '仓根规范\n', 'utf8')
    await writeFile(join(root, '.claude', 'rules', 'r.md'), '仓根规则\n', 'utf8')
    await writeFile(join(root, 'apps', 'AGENTS.md'), '中层规范\n', 'utf8')
    await writeFile(join(web, 'CLAUDE.md'), '子包规范\n', 'utf8')
    const s = await setupSession({ cwd: web, sessionId: 'p3', env: { ...CREDS }, configHome: join(root, 'config') })
    try {
      const 我们的 = (s.projectDocs?.docs ?? []).filter((d) => d.path.startsWith(root))
      expect(我们的.map((d) => d.content)).toEqual(['仓根规范\n', '仓根规则\n', '中层规范\n', '子包规范\n'])
      expect(我们的.map((d) => d.layer)).toEqual(['project', 'project', 'project', 'project'])
    } finally {
      await s.assembly.close()
    }
  }, 60_000)

  it('[AC-11] ★ 设置里的排除模式在装配侧真的生效', async () => {
    const root = await tempDir()
    const configHome = join(root, 'config')
    await mkdir(configHome, { recursive: true })
    await writeFile(join(root, 'CLAUDE.md'), '该被排除\n', 'utf8')
    await writeFile(join(root, 'AGENTS.md'), '该保留\n', 'utf8')
    await writeFile(
      join(configHome, 'settings.json'),
      JSON.stringify({ version: 1, values: { 'projectDocs.excludes': [join(root, 'CLAUDE.md')] } }),
      'utf8',
    )
    const s = await setupSession({ cwd: root, sessionId: 'p4', env: { ...CREDS }, configHome })
    try {
      const 我们的 = (s.projectDocs?.docs ?? []).filter((d) => d.path.startsWith(root))
      expect(我们的.map((d) => d.content)).toEqual(['该保留\n'])
    } finally {
      await s.assembly.close()
    }
  }, 60_000)
})
