import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'
import { parseTheme, themeFileOf, themeStyleTag } from '../src/theme.ts'

/**
 * 主题接缝（spec/web-ui.md 决策 4）：装一个主题不用改代码。
 * **重点是安全边界**：只接受 `--token: value`，其余丢弃——否则 `--x: </style><script>…`
 * 能跳出 style 标签执行脚本（注入的是 HTML 里的 `<style>`）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-theme-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function writeTheme(home: string, css: string): Promise<void> {
  await mkdir(join(home, '.config', 'daluo'), { recursive: true })
  await writeFile(themeFileOf(home), css)
}

describe('theme：只认 token 声明（安全边界）', () => {
  it('★ 合法 token 解析出来；**试图跳出 style 的值被丢弃**（这才是这条的门）', () => {
    const parsed = parseTheme([
      '--fg: #ff0000;',
      '--bg: rgb(1, 2, 3);',
      '--evil: </style><script>alert(1)</script>;', // 跳出 style：必须丢
      '--evil2: url("x")',                            // 引号：丢
      'body{color:red}',                             // 选择器：丢
      '@import url(https://evil.example/x.css);',     // @import：丢
      '/* 注释 */',
    ].join('\n'))
    expect(parsed.declarations.map((d) => d.name)).toEqual(['--fg', '--bg'])
    expect(parsed.dropped.join(' ')).toContain('--evil')
    expect(parsed.dropped.join(' ')).toContain('@import')
    expect(parsed.declarations.every((d) => !d.value.includes('<'))).toBe(true)
  })

  it('文件不存在 / 全是非法声明 → 空注入（fail-soft：主题是可选能力，不该拦住页面）', async () => {
    const home = await tempDir()
    expect(themeStyleTag(home).css).toBe('')
    await writeTheme(home, 'body{color:red}') // 没有一条合法 token
    const t = themeStyleTag(home)
    expect(t.css).toBe('')
    expect(t.dropped.length).toBeGreaterThan(0) // 但**不静默**：告诉用户写错了什么
  })

  it('★ 注入的外壳是**我们生成的**（`:root[data-theme]{…}`），值只含过滤后的 token', async () => {
    const home = await tempDir()
    await writeTheme(home, '--fg: #ff0000; --soft: #111111;')
    const t = themeStyleTag(home)
    expect(t.css).toContain(':root[data-theme]{')
    expect(t.css).toContain('--fg: #ff0000;')
    expect(t.css).not.toContain('<')
  })
})

describe('theme：真的注入到页面（真起服务）', () => {
  async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
      new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
    const server = createDaluoServer({ llm, cwd, guardian: false, webDir: join(import.meta.dirname, 'fixtures', 'web-shell') })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
  }

  it('★ 放了主题文件 → 页面里查得到那条 token；没放 → 注入为空（且页面照样能用）', async () => {
    const home = await tempDir()
    const cwd = await tempDir()
    const h = await startServer(cwd)
    try {
      const before = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      expect(before).not.toContain('--fg: #ff0000') // 没主题文件时不得凭空多出 token
      await writeTheme(home, '--fg: #ff0000;')
      process.env.HOME = home // homedir() 读 HOME（POSIX）——服务端每次请求重算，故不用重启
      process.env.USERPROFILE = home // homedir() 读 HOME（POSIX）——服务端每次请求重算，故不用重启
      const after = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      expect(after).toContain('--fg: #ff0000')
      expect(after).toContain('id="user-theme"') // 用户 token 注入在自带样式之后（用户优先）
      expect(after).not.toContain('</style><script>')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 恶意主题文件也注入不进去（越界内容被丢；页面里不得出现 script 突破）', async () => {
    const home = await tempDir()
    await writeTheme(home, '--evil: </style><script>alert(1)</script>;\n--ok: #00ff00;')
    process.env.HOME = home
    process.env.USERPROFILE = home
    const h = await startServer(await tempDir())
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      expect(html).toContain('--ok: #00ff00')       // 合法那条照常生效
      expect(html).not.toContain('alert(1)')        // 恶意的没进来
      expect(html).not.toContain('</style><script>')
    } finally {
      await h.close()
    }
  }, 60_000)
})
