import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildBwrapProfileArgs, setBwrapRun, setSandboxChains, setSandboxProbe } from '../../../src/agent/tools/sandbox.ts'
import { grepTool, globTool, rgExecForm, setRgProbe, matchGlob } from '../../../src/agent/tools/grep-glob.ts'
import { createPolicy } from '../../../src/agent/policy.ts'
import { toolMetaOf } from '../../../src/agent/tool-dispatch.ts'

/** grep/glob 工具（spec/grep-glob.md）：ripgrep 搜索（真实临时代码库）。 */

const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gg-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('grepTool', () => {
  it('找到含 pattern 的文件+行号（结构化）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const value = 1\nfunction helper() { return value }\n', 'utf8')
    await writeFile(join(repo, 'b.ts'), 'const other = 2\n', 'utf8')

    const result = await grepTool.run({ pattern: 'helper', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = result.output as { matches: { path: string; lineNumber: number; line: string }[]; total: number }
      expect(matches.total).toBe(1)
      expect(matches.matches[0]?.lineNumber).toBe(2)
      expect(matches.matches[0]?.line).toContain('helper')
    }
  })

  it('无命中 → 空结果', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const value = 1\n', 'utf8')

    const result = await grepTool.run({ pattern: 'no_such_symbol', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      expect((result.output as { total: number }).total).toBe(0)
    }
  })

  it('忽略 node_modules', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const TARGET = 1\n', 'utf8')
    await mkdir(join(repo, 'node_modules'), { recursive: true })
    await writeFile(join(repo, 'node_modules', 'dep.ts'), 'const TARGET = 999\n', 'utf8')

    const result = await grepTool.run({ pattern: 'TARGET', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = (result.output as { matches: { path: string }[] }).matches
      expect(matches.some((m) => m.path.includes('node_modules'))).toBe(false)
    }
  })
})

describe('grep head_limit', () => {
  it('head_limit 截断 → matches 受限 + truncated/notice', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 5 }, (_, i) => `hit line ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit line', path: repo, head_limit: 2 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; total: number; truncated: boolean; notice?: string }
      expect(out.matches.length).toBe(2)
      expect(out.truncated).toBe(true)
      expect(out.notice).toContain('截断')
    }
  })

  it('head_limit=0 → 不截断（全量）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 5 }, (_, i) => `hit ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 0 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; truncated: boolean }
      expect(out.matches.length).toBe(5)
      expect(out.truncated).toBe(false)
    }
  })

  it('head_limit 恰好 == 命中数 → truncated=false（不误报截断）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 2 }, (_, i) => `hit ${i}`).join('\n'), 'utf8')
    const result = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 2 })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: unknown[]; total: number; truncated: boolean }
      expect(out.total).toBe(2)
      expect(out.truncated).toBe(false)
    }
  })

  it('include 参数：仅搜匹配 glob 的文件（*.ts，跳过 .txt）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const TARGET = 1\n', 'utf8')
    await writeFile(join(repo, 'b.txt'), 'const TARGET = 999\n', 'utf8')
    const result = await grepTool.run({ pattern: 'TARGET', path: repo, include: '*.ts' })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const matches = (result.output as { matches: { path: string }[] }).matches
      expect(matches.some((m) => m.path.endsWith('.ts'))).toBe(true)
      expect(matches.some((m) => m.path.endsWith('.txt'))).toBe(false)
    }
  })
})

describe('glob 截断', () => {
  it('结果超 100 → truncated/notice + 前 100', async () => {
    const repo = await tempRepo()
    for (let i = 0; i < 105; i++) await writeFile(join(repo, `f${String(i).padStart(3, '0')}.txt`), '', 'utf8')
    const result = await globTool.run({ pattern: '*.txt', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { files: string[]; truncated: boolean; notice?: string }
      expect(out.files.length).toBe(100)
      expect(out.truncated).toBe(true)
      expect(out.notice).toContain('截断')
    }
  })
})

describe('globTool 基本（回归）', () => {
  it('找匹配文件（忽略 node_modules）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await mkdir(join(repo, 'sub'), { recursive: true })
    await writeFile(join(repo, 'sub', 'b.ts'), '', 'utf8')
    await mkdir(join(repo, 'node_modules'), { recursive: true })
    await writeFile(join(repo, 'node_modules', 'dep.ts'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*.ts', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files).toContain('sub/b.ts')
      expect(files.some((f) => f.includes('node_modules'))).toBe(false)
    }
  })

  it('exclude：多项排除（真实日志里模型为此绕去 bash 手搓 rg --glob !… 并失败）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')
    await mkdir(join(repo, 'docs'), { recursive: true })
    await writeFile(join(repo, 'docs', 'c.md'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*', path: repo, exclude: ['**/*.md'] })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files.some((f) => f.endsWith('.md'))).toBe(false)
    }
  })

  it('exclude：已带 ! 前缀不重复加；空串忽略（模型可能照抄 rg 写法）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')

    const result = await globTool.run({ pattern: '**/*', path: repo, exclude: ['!**/*.md', '  '] })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files).not.toContain('b.md')
    }
  })

  it('exclude 缺省不改变行为（回归）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')
    const result = await globTool.run({ pattern: '**/*', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      expect((result.output as { files: string[] }).files).toEqual(expect.arrayContaining(['a.ts', 'b.md']))
    }
  })
})



describe('ro 沙箱接线（spec/sandbox.md 演进：四个直 spawn 缺口收口——grep/glob 是唯一模型驱动的）', () => {
  afterEach(() => {
    setSandboxProbe(undefined)
    setSandboxChains(undefined)
    setBwrapRun(undefined)
  })

  it.skipIf(process.platform === 'win32')('★ rgExecForm：注入沙箱 ⇒ 包进 bwrap 只读形状（argv=构造器产物+rg+原参数）；没注入 ⇒ 裸 rg', async () => {
    const dir = await tempRepo()
    const argv = ['--json', '-n', 'needle', dir]
    expect(await rgExecForm(argv), '没注入就原样').toEqual({ command: 'rg', args: argv })
    setSandboxChains({ darwin: ['bwrap'] })
    setSandboxProbe(() => true)
    setBwrapRun(() => ({ status: 0, stderr: '' }))
    const form = await rgExecForm(argv, { workspace: dir, readOnly: true })
    expect(form.command).toBe('bwrap')
    expect(form.args, '形状探针跑的就是真构造器产物 ⇒ launch argv 与构造器逐字一致（含 inner 与参数）').toEqual([
      ...buildBwrapProfileArgs(dir, { readOnly: true, proc: 'fresh' }),
      'rg',
      ...argv,
    ])
  })

  it('★ 注入了沙箱但没有后端 ⇒ none 回落 inner ⇒ rg 原样跑（真 rg 真结果，不装假）', async () => {
    setSandboxChains({ darwin: [] })
    const dir = await tempRepo()
    await writeFile(join(dir, 'a.ts'), 'needle2 here\n')
    const out = (await grepTool.run({ pattern: 'needle2', path: dir, sandbox: { workspace: dir, readOnly: true } })) as { kind: string; output?: unknown }
    expect(out.kind, '回落裸跑也要能干活').toBe('success')
    expect(JSON.stringify(out.output)).toContain('a.ts')
  })

  it('★ policy 注入：workspace 档放行 grep ⇒ input 带 cwd + ro 沙箱（enableBashSandbox 开着）', () => {
    const policy = createPolicy({ cwd: resolve('/ws'), profile: 'workspace', enableBashSandbox: true, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x' }, meta: toolMetaOf(grepTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect(out.input?.sandbox).toEqual({ workspace: resolve('/ws'), readOnly: true })
    expect(out.input?.cwd).toBe(resolve('/ws'))
  })

  it('★ 决策层路径门（pathScoped 翻面）：搜索根在允许根之外 ⇒ 问（此前走「非路径工具放行」，任意路径可搜）', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'danger-full', enableBashSandbox: false, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x', path: '/etc' }, meta: toolMetaOf(grepTool) }) as { kind: string; question?: string }
    // **刀60 起是 ask 不是 deny**：grep/glob 是只读工具，跨根读在 `policy.ts` 里改成「问一句」
    // （写工具仍硬拒、凭据类路径仍硬拒，见 `policy.test.ts` 那一节）。这条判据守的**没变**：
    // 决策层认得路径、与档位无关（danger-full 也不能一声不响就搜到 `/etc`）。
    expect(out.kind, '即使 danger-full 也要问——路径门与档位独立（read_file 同款）').toBe('ask')
    expect(String(out.question)).toContain('/etc')
  })

  it('★ 相对搜索根：重写为 cwd 内绝对，注入不丢', () => {
    const policy = createPolicy({ cwd: resolve('/ws'), profile: 'workspace', enableBashSandbox: true, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: globTool.name, input: { pattern: '**/*.ts', path: 'sub' }, meta: toolMetaOf(globTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect(out.input?.path).toBe(join(resolve('/ws'), 'sub'))
    expect(out.input?.sandbox).toEqual({ workspace: resolve('/ws'), readOnly: true })
  })

  it('★ enableBashSandbox 关着 ⇒ 只读工具照常放行但**不注入**（开关语义与 bash 一致）', () => {
    const policy = createPolicy({ cwd: '/ws', profile: 'workspace', enableBashSandbox: false, forbiddenCommands: [] })
    const out = policy({ toolCallId: 'c1', toolName: grepTool.name, input: { pattern: 'x' }, meta: toolMetaOf(grepTool) }) as { kind: string; input?: Record<string, unknown> }
    expect(out.kind).toBe('allow')
    expect('sandbox' in (out.input ?? {})).toBe(false)
  })
})

describe('rg 缺席兜底（spec/grep-glob.md「rg 缺席兜底」节——setRgProbe 探针让有 rg 的机器也确定性打兜底路径）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  it('★ 探针说没 rg ⇒ glob 走兜底也成功（不再甩「brew install ripgrep」）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await mkdir(join(repo, 'sub'), { recursive: true })
    await writeFile(join(repo, 'sub', 'b.ts'), '', 'utf8')
    const result = await globTool.run({ pattern: '**/*.ts', path: repo })
    expect(result.kind, '兜底要把活干完，不是报环境账').toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toContain('a.ts')
      expect(files).toContain('sub/b.ts')
    }
  })

  it('★ 探针说没 rg ⇒ grep 走兜底也成功（行号/内容形状与 rg 路径同）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'const value = 1\nfunction helper() { return value }\n', 'utf8')
    const result = await grepTool.run({ pattern: 'helper', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { path: string; lineNumber: number; line: string }[]; total: number }
      expect(out.total).toBe(1)
      expect(out.matches[0]?.lineNumber).toBe(2)
      expect(out.matches[0]?.line).toContain('helper')
    }
  })

  it('★ 兜底路径按「文件里的声明」解码：GBK 的 HTML 里搜得到中文（此前是**静默空结果**）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    // 「中文」的 GBK 字节是 D6 D0 CE C4；`<meta charset=gbk>` 是文件自己说的，不是我们猜的
    const 头 = Buffer.from('<html><head><meta charset="gbk"></head><body>\n', 'latin1')
    const 正文 = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n</body></html>\n', 'latin1')])
    await writeFile(join(repo, 'page.html'), Buffer.concat([头, 正文]))
    const result = await grepTool.run({ pattern: '中文', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { line: string }[]; total: number }
      // 改造前：整读成 utf8 ⇒ 那行是乱码、`中文` 一个都匹配不上 ⇒ total 0（且不给任何提示）
      expect(out.total, '按 utf8 硬读的 GBK 文件是乱码，搜中文必然 miss').toBe(1)
      expect(out.matches[0]?.line).toContain('中文')
    }
  })

  it('★ 兜底路径认 BOM：带 BOM 的 UTF-16 文件里搜得到中文（此前被二进制嗅探整篇跳过）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(
      join(repo, 'u16.txt'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('头一行\n中文目标\n', 'utf16le')]),
    )
    const result = await grepTool.run({ pattern: '中文目标', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { lineNumber: number; line: string }[]; total: number }
      // 改造前：utf8 硬读出满篇 NUL ⇒ 二进制嗅探判定「不是文本」直接 continue ⇒ total 0
      expect(out.total).toBe(1)
      expect(out.matches[0]?.lineNumber, '解码正确时行号也是对的（第 2 行）').toBe(2)
    }
  })

  it('★ 真二进制仍被跳过（放宽解码不等于把二进制当文本）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'x.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0x41]))
    await writeFile(join(repo, 'ok.txt'), 'needle\n', 'utf8')
    const result = await grepTool.run({ pattern: 'needle', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { path: string }[]; total: number }
      expect(out.total).toBe(1)
      expect(out.matches[0]?.path, '命中的必须是文本文件，不是 x.bin').toContain('ok.txt')
    }
  })

  it('★ 兜底下的 exclude / node_modules 忽略与 rg 路径同语义', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), '', 'utf8')
    await writeFile(join(repo, 'b.md'), '', 'utf8')
    await mkdir(join(repo, 'node_modules'), { recursive: true })
    await writeFile(join(repo, 'node_modules', 'dep.ts'), '', 'utf8')
    const result = await globTool.run({ pattern: '**/*', path: repo, exclude: ['**/*.md'] })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const files = (result.output as { files: string[] }).files
      expect(files).toEqual(['a.ts'])
    }
  })

  it('★ 兜底下的 head_limit 截断语义与 rg 路径同（恰好等于命中数不误报）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), Array.from({ length: 3 }, (_, i) => `hit ${i}`).join('\n'), 'utf8')
    const exact = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 3 })
    expect(exact.kind).toBe('success')
    if (exact.kind === 'success') {
      expect((exact.output as { truncated: boolean }).truncated).toBe(false)
    }
    const cut = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 2 })
    expect(cut.kind).toBe('success')
    if (cut.kind === 'success') {
      const out = cut.output as { matches: unknown[]; truncated: boolean }
      expect(out.matches.length).toBe(2)
      expect(out.truncated).toBe(true)
    }
  })

  it('★ 兜底下非法正则 ⇒ 明文 error（JS RegExp 方言说破，不装假）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), 'x\n', 'utf8')
    const result = await grepTool.run({ pattern: '(', path: repo })
    expect(result.kind).toBe('error')
    if (result.kind === 'error') {
      expect(result.message).toContain('JS RegExp')
    }
  })

  it('matchGlob 语义：无斜杠打 basename；**/ 零层也中；带斜杠锚相对路径', () => {
    expect(matchGlob('a.ts', '*.ts')).toBe(true)
    expect(matchGlob('sub/dir/a.ts', '*.ts'), 'basename 语义：任意层都中').toBe(true)
    expect(matchGlob('a.ts', '**/*.ts')).toBe(true)
    expect(matchGlob('sub/b.ts', '**/*.ts')).toBe(true)
    expect(matchGlob('src/a.ts', 'src/*.ts')).toBe(true)
    expect(matchGlob('src/deep/a.ts', 'src/*.ts'), '单星不跨段').toBe(false)
    expect(matchGlob('b.md', '*.{ts,tsx}')).toBe(false)
    expect(matchGlob('c.tsx', '*.{ts,tsx}')).toBe(true)
    expect(matchGlob('sub/b.md', '**/*.md')).toBe(true)
  })

  it('★ 兜底路径也认每文件上限（G2-51）：rg 缺席时 `max_matches_per_file: 1` 同样只给一条', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'many.txt'), 'HIT a\nHIT b\n', 'utf8')
    const 一 = await grepTool.run({ pattern: 'HIT', path: repo, max_matches_per_file: 1 })
    const 出 = 一.kind === 'success' ? (一.output as { total: number }) : { total: -1 }
    expect(出.total, '兜底路径不许把「每文件上限」当耳边风').toBe(1)
  }, 30_000)

})

describe('rg 在场时的非 UTF-8 补扫（P1-01 的 grep 那半：rg 只认 UTF-8 族）', () => {
  it('★ GBK 文件里的中文靠补扫捞回来（rg 对 GBK 静默返回 0 条，实测 exit=1）', async () => {
    const repo = await tempRepo()
    const 头 = Buffer.from('<html><head><meta charset="gbk"></head><body>\n', 'latin1')
    const 正文 = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n</body></html>\n', 'latin1')])
    await writeFile(join(repo, 'page.html'), Buffer.concat([头, 正文]))
    const result = await grepTool.run({ pattern: '中文', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { line: string }[]; total: number; notice?: string }
      // 有 rg 的机器：rg 逐字节搜 UTF-8 模式 ⇒ 0 条 ⇒ 触发补扫（只扫非 UTF-8 文件）⇒ 命中。
      // 没 rg 的机器：走 else 分支的兜底，同样命中。两条路都必须给出这一条。
      expect(out.total, 'GBK 里的中文不许静默消失').toBe(1)
      expect(out.matches[0]?.line).toContain('中文')
    }
  }, 30_000)

  it('★ 补扫只在 rg 零结果时发生：UTF-8 文件里的命中不会重复追加', async () => {
    const repo = await tempRepo()
    // 同时放一个 UTF-8 中文文件和一个 GBK 文件：rg 命中前者（非零结果）⇒ 不补扫 ⇒ 恰好 1 条。
    // 如果补扫被无条件触发，这里会变成 2 条（GBK 那条被追加）。这就是这条测的分辨力。
    await writeFile(join(repo, 'utf8.txt'), '第一行\n中文目标\n', 'utf8')
    const 头 = Buffer.from('<html><head><meta charset="gbk"></head><body>\n', 'latin1')
    const gbk = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n', 'latin1')])
    await writeFile(join(repo, 'page.html'), Buffer.concat([头, gbk]))
    const result = await grepTool.run({ pattern: '中文', path: repo })
    expect(result.kind).toBe('success')
    if (result.kind === 'success') {
      const out = result.output as { matches: { path: string }[]; total: number; notice?: string }
      expect(out.total, '第 1 条来自 rg；第 2 条会是「补扫没被零结果门挡住」的破绽').toBe(1)
      expect(out.matches[0]?.path).toContain('utf8.txt')
      expect(out.notice, '有命中就不该有补扫说明').toBeUndefined()
    }
  }, 30_000)
})

describe('搜索边界参数（G2-51）', () => {
  it('★ `respect_git_ignore: false` ⇒ 连被 .gitignore 的也搜；缺省（true）⇒ git 仓里那文件看不见', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, '.gitignore'), 'ignored.txt\n', 'utf8')
    await writeFile(join(repo, 'ignored.txt'), 'NEEDLE-在忽略文件里\n', 'utf8')
    await writeFile(join(repo, 'kept.txt'), 'NEEDLE-在普通文件里\n', 'utf8')
    // **rg 只在 git 仓里套用 .gitignore**（实测：非仓目录下 `rg --hidden` 照样搜到 ignored.txt）——
    // 所以这里先 `git init`；git 不可用时退化成只验「显式关掉搜得到」那一半（不假装验过另一半）。
    let 是Git仓 = true
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' })
    } catch {
      是Git仓 = false
    }

    const 全搜 = await grepTool.run({ pattern: 'NEEDLE', path: repo, respect_git_ignore: false })
    const 出2 = 全搜.kind === 'success' ? (全搜.output as { matches: { path: string }[] }) : { matches: [] }
    expect(出2.matches.some((m) => m.path.includes('ignored.txt')), '显式关掉 ⇒ 搜得到').toBe(true)
    expect(出2.matches.some((m) => m.path.includes('kept.txt')), '普通文件照搜').toBe(true)

    if (是Git仓) {
      const 缺省 = await grepTool.run({ pattern: 'NEEDLE', path: repo })
      const 出1 = 缺省.kind === 'success' ? (缺省.output as { matches: { path: string }[] }) : { matches: [] }
      expect(出1.matches.some((m) => m.path.includes('ignored.txt')), '.gitignore 缺省就该被尊重').toBe(false)
    }
  }, 30_000)

  it('★ `max_matches_per_file: 1` ⇒ 同一文件只出一条（rg 的 --max-count 口径）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'many.txt'), 'HIT a\nHIT b\nHIT c\n', 'utf8')
    const 全 = await grepTool.run({ pattern: 'HIT', path: repo })
    const 出1 = 全.kind === 'success' ? (全.output as { total: number }) : { total: 0 }
    expect(出1.total).toBe(3)
    const 一 = await grepTool.run({ pattern: 'HIT', path: repo, max_matches_per_file: 1 })
    const 出2 = 一.kind === 'success' ? (一.output as { total: number }) : { total: -1 }
    expect(出2.total, '每文件上限 1').toBe(1)
  }, 30_000)

  it('★ 俩参数在工具面上真的暴露（模型写得出来才算数）', () => {
    const props = grepTool.parameters.properties as Record<string, unknown>
    expect(props.respect_git_ignore).toBeDefined()
    expect(props.max_matches_per_file).toBeDefined()
    expect(props.head_limit, 'total_max_matches 在本仓叫 head_limit（既有）').toBeDefined()
  })
})
