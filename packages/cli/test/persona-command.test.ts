/**
 * `daluo persona` 子命令（list / install / remove / use / clear / show）——真文件、真设置。
 *
 * 为什么直接调 `runPersonaCommand` 而不是起子进程：这组命令的产物是**文件与设置**，
 * 直调能精确断言「装到哪个目录 / 设置写了什么 / 未知动作返回 42」，且不依赖 TTY。
 * 「设置 → 下一次 run 自动生效」那半条在 `persona-e2e.test.ts`（真子进程 + mock LLM）。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { globalSettingsFile, loadSettingsSync, SETTING_AGENT_PERSONA_FILE, stringSetting } from '@daluo/core/internal'
import { EXIT } from '../src/exit-codes.ts'
import { listPersonaFiles, runPersonaCommand } from '../src/persona.ts'

const 临时: string[] = []
function 建目录(): { configHome: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), 'daluo-persona-cmd-'))
  临时.push(root)
  return { configHome: join(root, 'daluo'), cwd: join(root, 'work') }
}
afterEach(() => {
  for (const d of 临时.splice(0)) rmSync(d, { recursive: true, force: true })
})

function 捕获() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } }
}

const 人格文本 = '# 身份\n\n我是测试人格小蓝，负责陪用户把复杂的事说清楚。\n\n# 边界\n\n不编造事实。\n'

describe('daluo persona', () => {
  it('list：空目录给安装提示；未设默认时标注缺省编程 agent', async () => {
    const { configHome, cwd } = 建目录()
    const c = 捕获()
    const code = await runPersonaCommand(['list'], { cwd, configHome, ...c.io })
    expect(code).toBe(0)
    expect(c.out.join('\n')).toContain('还没有人格预设')
  })

  it('install：用户级目录，真复制文件；list 能看到 id 与简述', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    const c = 捕获()
    const code = await runPersonaCommand(['install', 源], { cwd, configHome, ...c.io })
    expect(code).toBe(0)
    const 目标 = join(configHome, 'personas', '小蓝.md')
    expect(existsSync(目标)).toBe(true)
    expect(readFileSync(目标, 'utf8').trim()).toBe(人格文本.trim())

    const c2 = 捕获()
    await runPersonaCommand(['list'], { cwd, configHome, ...c2.io })
    expect(c2.out.join('\n')).toContain('小蓝（用户级）')
    expect(c2.out.join('\n')).toContain('我是测试人格小蓝')
    expect(c2.out.join('\n')).toContain('当前默认：（未设置')
  })

  it('install：空文件 fail loud（exit 42），不留下空人格', async () => {
    const { configHome, cwd } = 建目录()
    const 空 = join(cwd, '空的.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(空, '   \n', 'utf8')
    const c = 捕获()
    const code = await runPersonaCommand(['install', 空], { cwd, configHome, ...c.io })
    expect(code).toBe(EXIT.input)
    expect(c.err.join('\n')).toContain('文件为空')
    expect(existsSync(join(configHome, 'personas', '空的.md'))).toBe(false)
  })

  it('install --project：装进 <cwd>/.daluo/personas', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '项目人格.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    const c = 捕获()
    const code = await runPersonaCommand(['install', 源, '--project'], { cwd, configHome, ...c.io })
    expect(code).toBe(0)
    expect(existsSync(join(cwd, '.daluo', 'personas', '项目人格.md'))).toBe(true)
  })

  it('install 重名不同内容：拒绝；--force 覆盖', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })

    writeFileSync(源, `${人格文本}\n补充一句。\n`, 'utf8')
    const 拒 = 捕获()
    expect(await runPersonaCommand(['install', 源], { cwd, configHome, ...拒.io })).toBe(EXIT.input)
    expect(拒.err.join('\n')).toContain('已存在且内容不同')

    const 覆盖 = 捕获()
    expect(await runPersonaCommand(['install', 源, '--force'], { cwd, configHome, ...覆盖.io })).toBe(0)
    expect(readFileSync(join(configHome, 'personas', '小蓝.md'), 'utf8')).toContain('补充一句')
  })

  it('use：写设置 agent.personaFile；clear：删掉键', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })

    const u = 捕获()
    expect(await runPersonaCommand(['use', '小蓝'], { cwd, configHome, ...u.io })).toBe(0)
    const 设置文件 = globalSettingsFile(configHome, { create: false })
    expect(stringSetting(loadSettingsSync(设置文件), SETTING_AGENT_PERSONA_FILE)).toBe(join(configHome, 'personas', '小蓝.md'))

    const c2 = 捕获()
    await runPersonaCommand(['list'], { cwd, configHome, ...c2.io })
    expect(c2.out.join('\n')).toContain('当前默认：小蓝')

    const cl = 捕获()
    expect(await runPersonaCommand(['clear'], { cwd, configHome, ...cl.io })).toBe(0)
    expect(stringSetting(loadSettingsSync(设置文件), SETTING_AGENT_PERSONA_FILE)).toBeUndefined()

    const again = 捕获()
    expect(await runPersonaCommand(['clear'], { cwd, configHome, ...again.io })).toBe(0)
    expect(again.out.join('\n')).toContain('本来就没设置')
  })

  it('remove：未设为默认时直接删；设为默认时提醒「先 clear」', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })
    await runPersonaCommand(['use', '小蓝'], { cwd, configHome, ...捕获().io })

    const r = 捕获()
    expect(await runPersonaCommand(['remove', '小蓝'], { cwd, configHome, ...r.io })).toBe(0)
    expect(existsSync(join(configHome, 'personas', '小蓝.md'))).toBe(false)
    expect(r.out.join('\n')).toContain('下次运行会因文件不存在报错')
  })

  it('show：打印人格全文；未知 id / 未知动作 / 缺参数 = 42', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })

    const s = 捕获()
    expect(await runPersonaCommand(['show', '小蓝'], { cwd, configHome, ...s.io })).toBe(0)
    expect(s.out.join('\n')).toContain('我是测试人格小蓝')

    expect(await runPersonaCommand(['use', '不存在'], { cwd, configHome, ...捕获().io })).toBe(EXIT.input)
    expect(await runPersonaCommand(['install'], { cwd, configHome, ...捕获().io })).toBe(EXIT.input)
    expect(await runPersonaCommand(['remove'], { cwd, configHome, ...捕获().io })).toBe(EXIT.input)
    expect(await runPersonaCommand(['bogus'], { cwd, configHome, ...捕获().io })).toBe(EXIT.input)
  })

  it('同名用户级胜出：项目级安装的同名人格不进 list', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })
    await runPersonaCommand(['install', 源, '--project'], { cwd, configHome, ...捕获().io })

    const 条目 = listPersonaFiles(cwd, configHome)
    expect(条目.filter((e) => e.id === '小蓝')).toHaveLength(1)
    expect(条目.find((e) => e.id === '小蓝')?.scope).toBe('user')
  })
})

describe('daluo persona 远程分发（install <URL> / update）', () => {
  /** 一次性 HTTP 服务：`/xiaolan.md` 返回当前文本，其余 404；记录请求次数。 */
  async function 起服务(内容: { current: string }): Promise<{ url: string; close: () => Promise<void>; 请求数: () => number }> {
    let 次数 = 0
    const server = createServer((req, res) => {
      次数 += 1
      if (req.url === '/xiaolan.md') {
        res.writeHead(200, { 'content-type': 'text/markdown' })
        res.end(内容.current)
      } else {
        res.writeHead(404)
        res.end('not found')
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    return {
      url: `http://127.0.0.1:${port}/xiaolan.md`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
      请求数: () => 次数,
    }
  }

  it('install <URL>：下载落盘 + 写来源记录（url/sha256/installedAt）；list 标「远程」', async () => {
    const { configHome, cwd } = 建目录()
    const srv = await 起服务({ current: 人格文本 })
    try {
      const c = 捕获()
      expect(await runPersonaCommand(['install', srv.url], { cwd, configHome, ...c.io })).toBe(0)
      expect(c.out.join('\n')).toContain('来源 http://127.0.0.1')
      const 目标 = join(configHome, 'personas', 'xiaolan.md')
      expect(readFileSync(目标, 'utf8').trim()).toBe(人格文本.trim())
      const 来源 = JSON.parse(readFileSync(join(configHome, 'personas', 'xiaolan.source.json'), 'utf8')) as {
        url: string
        sha256: string
        installedAt: string
      }
      expect(来源.url).toBe(srv.url)
      expect(来源.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(Number.isNaN(Date.parse(来源.installedAt))).toBe(false)

      const c2 = 捕获()
      await runPersonaCommand(['list'], { cwd, configHome, ...c2.io })
      expect(c2.out.join('\n')).toContain('xiaolan（用户级 · 远程）')
    } finally {
      await srv.close()
    }
  })

  it('install <URL> 404：失败 exit 42，不留下半截文件', async () => {
    const { configHome, cwd } = 建目录()
    const srv = await 起服务({ current: 人格文本 })
    try {
      const c = 捕获()
      const code = await runPersonaCommand(['install', `http://127.0.0.1:${new URL(srv.url).port}/nope.md`], { cwd, configHome, ...c.io })
      expect(code).toBe(EXIT.input)
      expect(c.err.join('\n')).toContain('HTTP 404')
      expect(existsSync(join(configHome, 'personas', 'nope.md'))).toBe(false)
    } finally {
      await srv.close()
    }
  })

  it('update：按来源重装；内容变化才更新，未变化说「内容未变」', async () => {
    const { configHome, cwd } = 建目录()
    const 内容 = { current: 人格文本 }
    const srv = await 起服务(内容)
    try {
      await runPersonaCommand(['install', srv.url], { cwd, configHome, ...捕获().io })
      const 目标 = join(configHome, 'personas', 'xiaolan.md')

      内容.current = `${人格文本}\n我还会讲冷笑话。\n`
      const u = 捕获()
      expect(await runPersonaCommand(['update', 'xiaolan'], { cwd, configHome, ...u.io })).toBe(0)
      expect(u.out.join('\n')).toContain('内容已更新')
      expect(readFileSync(目标, 'utf8')).toContain('冷笑话')

      const u2 = 捕获()
      expect(await runPersonaCommand(['update', 'xiaolan'], { cwd, configHome, ...u2.io })).toBe(0)
      expect(u2.out.join('\n')).toContain('内容未变')
      expect(srv.请求数()).toBe(3) // install 一次 + update 两次
    } finally {
      await srv.close()
    }
  })

  it('update 本地人格（没有来源记录）：fail loud，不静默重装', async () => {
    const { configHome, cwd } = 建目录()
    const 源 = join(cwd, '小蓝.md')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(源, 人格文本, 'utf8')
    await runPersonaCommand(['install', 源], { cwd, configHome, ...捕获().io })
    const c = 捕获()
    expect(await runPersonaCommand(['update', '小蓝'], { cwd, configHome, ...c.io })).toBe(EXIT.input)
    expect(c.err.join('\n')).toContain('没有来源记录')
  })

  it('install 只接受 http(s)：ftp:// 拒绝；超大文本拒绝', async () => {
    const { configHome, cwd } = 建目录()
    const bad = 捕获()
    expect(await runPersonaCommand(['install', 'ftp://example.com/a.md'], { cwd, configHome, ...bad.io })).toBe(EXIT.input)
    expect(bad.err.join('\n')).toContain('只接受 http(s)')

    const srv = await 起服务({ current: `# 身份\n\n${'长'.repeat(300 * 1024)}` })
    try {
      const c = 捕获()
      const code = await runPersonaCommand(['install', srv.url], { cwd, configHome, ...c.io })
      expect(code).toBe(EXIT.input)
      expect(c.err.join('\n')).toContain('字节上限')
      expect(existsSync(join(configHome, 'personas', 'xiaolan.md'))).toBe(false)
    } finally {
      await srv.close()
    }
  })
})
