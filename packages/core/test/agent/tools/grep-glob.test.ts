import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { buildBwrapProfileArgs, setBwrapRun, setSandboxChains, setSandboxProbe } from '../../../src/agent/tools/sandbox.ts'
import { grepTool, globTool, rgExecForm, setRgProbe, matchGlob } from '../../../src/agent/tools/grep-glob.ts'
import { readFileTool } from '../../../src/agent/tools/read-file.ts'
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
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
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
    const result = await globTool.run({ ...{ pattern: '*.txt', path: repo }, cwd: repo })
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

    const result = await globTool.run({ ...{ pattern: '**/*.ts', path: repo }, cwd: repo })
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

    const result = await globTool.run({ ...{ pattern: '**/*', path: repo, exclude: ['**/*.md'] }, cwd: repo })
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

    const result = await globTool.run({ ...{ pattern: '**/*', path: repo, exclude: ['!**/*.md', '  '] }, cwd: repo })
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
    const result = await globTool.run({ ...{ pattern: '**/*', path: repo }, cwd: repo })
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
    const result = await globTool.run({ ...{ pattern: '**/*.ts', path: repo }, cwd: repo })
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
    const result = await globTool.run({ ...{ pattern: '**/*', path: repo, exclude: ['**/*.md'] }, cwd: repo })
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

/**
 * **三种输出模式 + 上下文行 + 多行匹配**（`U-05`，2026-11-26 对标 CC 的 `Grep`）。
 *
 * 缺口：我们只给「命中行」。而日常真正要问的常常是另外三个：
 * ①「哪些文件里有」（内容刷屏时只要文件名）、②「每个文件几处」（判影响面）、
 * ③「命中前后几行长什么样」（读代码时最重要，此前只能 `read_file` 再按行号猜）。
 * 参考项目里 **CC 三种都有**（`output_mode` + `-A/-B/-C` + `multiline`）；dsh 只有 pattern/path/include。
 *
 * 缺省仍 `content`（**零回归**）：不传新参数时输出与改动前逐字一致。
 */
describe('grep 输出模式与上下文（U-05）', () => {
  const 搭 = async (): Promise<string> => {
    const repo = await tempRepo()
    await writeFile(
      join(repo, 'a.ts'),
      ['line1', 'line2', 'target here', 'line4', 'line5', 'target again', 'line7'].join('\n') + '\n',
      'utf8',
    )
    await writeFile(join(repo, 'b.ts'), 'nothing\n', 'utf8')
    await writeFile(join(repo, 'c.ts'), 'target x\ntarget y\ntarget z\n', 'utf8')
    return repo
  }

  it('[AC-1] ★ 缺省仍是 content（**零回归**）：不传 output_mode ⇒ 逐字与改动前同形', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      type 命中 = { path: string; lineNumber: number; line: string; before?: string[]; after?: string[] }
      const o = r.output as { matches: 命中[]; total: number }
      expect(o.matches.every((m) => typeof m.line === 'string' && m.line !== '')).toBe(true)
      expect(o.total).toBe(5)
      expect(o.matches.every((m) => m.before === undefined && m.after === undefined)).toBe(true)
    }
  })

  it('[AC-2] ★ `files_with_matches` ⇒ 只给文件路径，**去重**且不铺内容', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo, output_mode: 'files_with_matches' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { files: string[]; total: number; matches?: unknown }
      expect(o.files.map((f) => f.split('/').pop()).sort()).toEqual(['a.ts', 'c.ts'])
      expect(o.total, 'total = 命中的文件数').toBe(2)
      expect(o.matches, '这个模式不该给命中行').toBeUndefined()
    }
  })

  it('[AC-3] ★ `count` ⇒ 每个文件几处（按文件分组，数值真数对）', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo, output_mode: 'count' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: { path: string; count: number }[]; total: number }
      const 按名 = new Map(o.counts.map((c) => [c.path.split('/').pop() ?? '', c.count]))
      expect(按名.get('a.ts')).toBe(2)
      expect(按名.get('c.ts')).toBe(3)
      expect(o.total, 'total = 命中总数').toBe(5)
    }
  })

  it('[AC-4] ★ `context_before` / `context_after` ⇒ 命中前后各给几行（**内容真对**）', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo, context_before: 1, context_after: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { path: string; lineNumber: number; before?: string[]; after?: string[] }[] }
      const 第一条 = o.matches.find((m) => m.path.endsWith('a.ts') && m.lineNumber === 3)
      expect(第一条?.before, 'a.ts 第 3 行前面是 line2').toEqual(['line2'])
      expect(第一条?.after, '后面是 line4').toEqual(['line4'])
    }
  })

  it('[AC-4] ★ `context` 一个数 ⇒ 前后同宽（别名，不要求模型写两遍）', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target here', path: repo, context: 2 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { before?: string[]; after?: string[] }[] }
      expect(o.matches[0]?.before, 'line1, line2').toEqual(['line1', 'line2'])
      expect(o.matches[0]?.after, 'line4, line5').toEqual(['line4', 'line5'])
    }
  })

  it('[AC-4] ★ 文件**边界**不吃越界上下文（第 1 行命中时没有 before）', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: '^target x', path: repo, context: 3 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { before?: string[]; after?: string[] }[] }
      expect(o.matches[0]?.before ?? [], 'c.ts 第 1 行命中 ⇒ 没有前文').toEqual([])
      expect(o.matches[0]?.after, '后面两行都在').toEqual(['target y', 'target z'])
    }
  })

  it('[AC-5] ★ `multiline` ⇒ 跨行模式能命中（`\\n` 在模式里生效）', async () => {
    const repo = await 搭()
    const 单行 = await grepTool.run({ pattern: 'target here\\nline4', path: repo })
    if (单行.kind === 'success') expect((单行.output as { total: number }).total, '不开 multiline 搜不到').toBe(0)
    const 多行 = await grepTool.run({ pattern: 'target here\\nline4', path: repo, multiline: true })
    expect(多行.kind).toBe('success')
    if (多行.kind === 'success') expect((多行.output as { total: number }).total).toBe(1)
  })

  it('[AC-6] ★ 非法 output_mode **fail loud**（不静默退回 content）', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo, output_mode: 'nonsense' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('output_mode')
      expect(r.message, '要告诉它三个合法值').toMatch(/content|files_with_matches|count/)
    }
  })

  it('[AC-7] ★ 上下文/多行只对 content 有意义 ⇒ 在其它模式下**不静默忽略**，给出提示', async () => {
    const repo = await 搭()
    const r = await grepTool.run({ pattern: 'target', path: repo, output_mode: 'count', context: 2, multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { notice?: string }
      expect(o.notice, '要说明「这两个参数只在 content 下生效」').toMatch(/context|multiline/)
    }
  })
})

/**
 * **兜底路径（rg 缺席）也要有三种模式与上下文**（`U-05` AC-8）。
 *
 * 为什么单独钉：rg 那条路与 node 兜底是**两套实现**（一个是解析 rg 的 JSON 事件流，一个是自己按行切），
 * 只测 rg 那条路的话，「兜底只实现了一半」这种漏法完全看不见 —— 而本仓装 rg 的机器和不装的机器是同一批用户。
 */
describe('grep 新参数走内置兜底（AC-8）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  const 搭 = async (): Promise<string> => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.ts'), ['one', 'two', 'hit', 'four', 'five', 'hit', 'seven'].join('\n') + '\n', 'utf8')
    return repo
  }

  it('[AC-8] ★ 兜底 + files_with_matches ⇒ 去重的文件列表', async () => {
    setRgProbe(() => false)
    const r = await grepTool.run({ pattern: 'hit', path: await 搭(), output_mode: 'files_with_matches' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { files: string[] }
      expect(o.files.map((f) => f.split('/').pop())).toEqual(['a.ts'])
    }
  })

  it('[AC-8] ★ 兜底 + count ⇒ 数值与 rg 路径一致', async () => {
    setRgProbe(() => false)
    const r = await grepTool.run({ pattern: 'hit', path: await 搭(), output_mode: 'count' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect((r.output as { counts: { count: number }[] }).counts[0]?.count).toBe(2)
  })

  it('[AC-8] ★ 兜底 + context ⇒ 前后行内容真对（第 3 行命中：前 two、后 four）', async () => {
    setRgProbe(() => false)
    const r = await grepTool.run({ pattern: '^hit$', path: await 搭(), context: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { lineNumber: number; before?: string[]; after?: string[] }[] }
      const 第一条 = o.matches.find((m) => m.lineNumber === 3)
      expect(第一条?.before).toEqual(['two'])
      expect(第一条?.after).toEqual(['four'])
    }
  })
})

/**
 * **第二轮对抗审查挖出来的五个真缺陷**（`U-05`，2026-11-26）。
 *
 * 都是「读代码看不出来、真跑才现形」的形态，所以每条都留一条能复现它的判据：
 * ①`-` 开头的模式被当 rg 选项（`--files` 静默 0、`--pre=…` 直接报错）；
 * ②`count`/`files_with_matches` 的数字是**截断后**的（300 处报成 49）；
 * ③相邻命中丢 `before`（rg 对同一段上下文只发一次 `context` 事件）；
 * ④`multiline` 在 rg 缺席的兜底路径上被静默忽略（0 命中、无提示）；
 * ⑤兜底路径搜**单个文件**恒 0 命中（`walkFiles` 只会往下走目录）。
 */
describe('grep 第二轮对抗审查的五个缺陷（AC-9..AC-13）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  it('[AC-9] ★ `-` 开头的模式是**模式**，不是 rg 选项（`--files` 不许静默 0）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), '--files is a flag name\nplain\n', 'utf8')
    const r = await grepTool.run({ pattern: '--files', path: repo })
    expect(r.kind, '此前：被当选项 ⇒ 静默 0 或报错').toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { total: number; matches: { line: string }[] }
      expect(o.total).toBe(1)
      expect(o.matches[0]?.line).toContain('--files')
    }
  })

  it('[AC-10] ★ `count` 的**数字是全量的**：head_limit 只截「列出几个文件」，不许截计数', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'big.txt'), Array.from({ length: 300 }, (_, i) => `hit ${String(i)}`).join('\n') + '\n', 'utf8')
    await writeFile(join(repo, 'small.txt'), 'hit x\n', 'utf8')
    // 先拿全量做基准（列哪个文件受 mtime 排序影响，断言不能绑顺序）
    const 全 = await grepTool.run({ pattern: 'hit', path: repo, output_mode: 'count' })
    const 真值 = new Map(((全 as { output: { counts: { path: string; count: number }[] } }).output.counts).map((c) => [c.path, c.count]))
    expect([...真值.values()].sort((a, b) => a - b), '基准：1 处与 300 处').toEqual([1, 300])

    const r = await grepTool.run({ pattern: 'hit', path: repo, output_mode: 'count', head_limit: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: { path: string; count: number }[]; total: number; files: number; truncated: boolean; notice?: string }
      expect(o.counts, '只列 1 个文件').toHaveLength(1)
      expect(o.counts[0]?.count, '★ 列出来的那个文件，计数必须是它**真实**的数（300 不许报成 49）').toBe(真值.get(o.counts[0]?.path ?? ''))
      expect(o.total, 'total = 全量命中数').toBe(301)
      expect(o.files, '文件总数也是全量的').toBe(2)
      expect(o.notice, '要说明截的是「列出几个文件」，不是计数').toMatch(/全量|计数/)
    }
  })

  it('[AC-10] ★ `files_with_matches` 的 total 是**文件总数**（不是截断后的条数）', async () => {
    const repo = await tempRepo()
    for (const n of ['a', 'b', 'c']) await writeFile(join(repo, `${n}.ts`), 'needle\n', 'utf8')
    const r = await grepTool.run({ pattern: 'needle', path: repo, output_mode: 'files_with_matches', head_limit: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { files: string[]; total: number; truncated: boolean }
      expect(o.files).toHaveLength(1)
      expect(o.total).toBe(3)
      expect(o.truncated).toBe(true)
    }
  })

  it('[AC-11] ★ **相邻命中**：`mid` 同时是上一条的 after 与下一条的 before（不许丢）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'one.txt'), 'line1\nhit A\nmid\nhit B\nline5\n', 'utf8')
    const r = await grepTool.run({ pattern: 'hit', path: repo, context: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { lineNumber: number; before?: string[]; after?: string[] }[] }
      const A = o.matches.find((m) => m.lineNumber === 2)
      const B = o.matches.find((m) => m.lineNumber === 4)
      expect(A?.after, 'A 的 after 是 mid').toEqual(['mid'])
      expect(B?.before, '★ B 的 before 也是 mid（此前是空）').toEqual(['mid'])
    }
  })

  it('[AC-12] ★ `multiline` 在**兜底路径**上也生效（不许静默 0）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\ngamma\n', 'utf8')
    const r = await grepTool.run({ pattern: 'alpha\\nbeta', path: repo, multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { total: number; matches: { lineNumber: number }[] }
      expect(o.total, 'RG 缺席时也要能跨行命中').toBe(1)
      expect(o.matches[0]?.lineNumber, '命中落在第一行').toBe(1)
    }
  })

  it('[AC-12] ★ `multiline` 在 `count` 模式下**不是**「被忽略」——别给假旁注', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\n', 'utf8')
    const r = await grepTool.run({ pattern: 'alpha\\nbeta', path: repo, output_mode: 'count', multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: { count: number }[]; notice?: string }
      expect(o.counts[0]?.count, 'multiline 在聚合模式下同样生效').toBe(1)
      expect(o.notice ?? '', '不许说「multiline 本次忽略」').not.toContain('multiline')
    }
  })

  it('[AC-13] ★ 兜底路径搜**单个文件**要能命中（此前恒 0）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    const 文件 = join(repo, 'a.txt')
    await writeFile(文件, 'hit a1\nhit a2\n', 'utf8')
    const r = await grepTool.run({ pattern: 'hit', path: 文件 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect((r.output as { total: number }).total, '搜索根是文件时也要搜').toBe(2)
  })
})

/**
 * **第二轮对抗审查（Claude Code 真跑）又挖出来四条**（`U-05`，2026-11-26）。
 *
 * 第一轮修完「相邻命中丢 before」之后，第二轮发现修法**换了个形态又错**：
 * 上下文窗口按「出现在前/后」取，没按**行号距离** ⇒ 三条相邻命中全都拿到了两行前的那条 `before`。
 * 另外三条同样是「读代码看不出来」的形态。这一节把它们逐条钉住，并加一条**两条路径逐字段对拍**。
 */
describe('grep 第二轮对抗审查的四条（AC-14..AC-17）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  it('[AC-14] ★ 上下文窗口按**行号距离**算：三条相邻命中不许互相蹭前文', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'r.txt'), 'l1\nl2\nhit3\nhit4\nhit5\nl6\nl7\n', 'utf8')
    const r = await grepTool.run({ pattern: 'hit', path: repo, context: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { lineNumber: number; before?: string[]; after?: string[] }[] }
      const 取 = (n: number) => o.matches.find((m) => m.lineNumber === n)
      expect(取(3)?.before, 'hit3 前一行是 l2').toEqual(['l2'])
      expect(取(4)?.before, '★ hit4 前一行是 hit3（**命中行**，不算上下文）⇒ 空').toEqual([])
      expect(取(5)?.before, '★ 同上').toEqual([])
      expect(取(5)?.after, 'hit5 后一行是 l6').toEqual(['l6'])
      expect(取(3)?.after, 'hit3 后一行是 hit4（命中行）⇒ 空').toEqual([])
    }
  })

  it('[AC-15] ★ **两条路径逐字段对拍**：同一份夹具，rg 与兜底的 lineNumber/line/before/after/total 全等', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), 'l1\nl2\nhit3\nhit4\nl6\n', 'utf8')
    const 入参 = { pattern: 'hit', path: repo, context: 1 }
    const 跑一遍 = async (): Promise<unknown> => {
      const r = await grepTool.run(入参)
      const o = (r as { output: { matches: unknown[]; total: number } }).output
      return { matches: o.matches, total: o.total }
    }
    const rg结果 = await 跑一遍()
    setRgProbe(() => false)
    const 兜底结果 = await 跑一遍()
    expect(兜底结果, '★ 有无 rg 必须给同一个答案（这是本仓最容易漏的形态）').toEqual(rg结果)
  })

  it('[AC-16] ★ 兜底 multiline 要带 `m` 标志：`^beta` 与 rg 一样能命中', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\ngamma\n', 'utf8')
    const r = await grepTool.run({ pattern: '^beta', path: repo, multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { total: number; matches: { lineNumber: number; line: string }[] }
      expect(o.total, '★ 只给 `s` 时这里恒 0（rg 是 1）').toBe(1)
      expect(o.matches[0]?.lineNumber).toBe(2)
    }
  })

  it('[AC-16] ★ 兜底 multiline 的 `after` 从**匹配结束行**之后算（不把自己后半段当上下文）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\ngamma\n', 'utf8')
    const r = await grepTool.run({ pattern: 'alpha\\nbeta', path: repo, multiline: true, context: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { line: string; after?: string[] }[] }
      /**
       * `line` 的契约是**命中起始那一行的内容**（`alpha`），不是整段匹配块 ——
       * 第三轮审查发现两条路在这一点上不一致（rg 给 `lines.text` 整块、兜底给整行），
       * 现在统一成「起始行内容」，`lineNumber` 给起始行。
       */
      expect(o.matches[0]?.line, '起始行内容').toBe('alpha')
      expect(o.matches[0]?.after, '★ 从第 2 行之后起算').toEqual(['gamma'])
    }
  })

  it('[AC-17] ★ 兜底：搜索根是**单个文件** ⇒ 能搜到，且 `include` 对它**不生效**（与 rg 一致）', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    const 文件 = join(repo, 'adj.txt')
    await writeFile(文件, 'ctx0\nhit A\nhit B\n', 'utf8')
    const 中 = await grepTool.run({ pattern: 'hit', path: 文件, include: '*.txt' })
    expect(中.kind).toBe('success')
    if (中.kind === 'success') expect((中.output as { total: number }).total, 'include 与文件对得上').toBe(2)
    /**
     * `include: '*.md'` 对**显式给出的文件**不生效 —— 这是 rg 的行为（`--glob` 只作用于目录遍历），
     * 第三轮审查实测「同参 rg 给 3 条、兜底给 0 条」时发现的。两条路现在统一成「显式文件不筛」：
     * 用户点名了那个文件，`include` 对它没有意义。
     */
    const 不中 = await grepTool.run({ pattern: 'hit', path: 文件, include: '*.md' })
    if (不中.kind === 'success') expect((不中.output as { total: number }).total, '显式文件不套 include').toBe(2)
  })

  it('[AC-18] ★ `offset` 翻页：content 跳过 N 条命中、count 跳过 N 个文件', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), 'hit1\nhit2\nhit3\n', 'utf8')
    const 第一页 = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 2 })
    const 第二页 = await grepTool.run({ pattern: 'hit', path: repo, head_limit: 2, offset: 2 })
    if (第一页.kind === 'success' && 第二页.kind === 'success') {
      const 一 = (第一页.output as { matches: { lineNumber: number }[] }).matches.map((m) => m.lineNumber)
      const 二 = (第二页.output as { matches: { lineNumber: number }[] }).matches.map((m) => m.lineNumber)
      expect(一).toEqual([1, 2])
      expect(二, '跳过前 2 条').toEqual([3])
    }
  })

  it('[AC-18] ★ 聚合模式下 `max_matches_per_file` 不生效 ⇒ **要说一句**（不许静默）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'a.txt'), 'hit\nhit\nhit\n', 'utf8')
    const r = await grepTool.run({ pattern: 'hit', path: repo, output_mode: 'count', max_matches_per_file: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: { count: number }[]; notice?: string }
      expect(o.counts[0]?.count, '聚合模式给**全量**计数（截小是骗人）').toBe(3)
      expect(o.notice ?? '', '★ 要说明这个参数在聚合模式下不生效').toContain('max_matches_per_file')
    }
  })
})

/**
 * **第三轮对抗审查**（Claude Code 真跑）挖出的四条（`U-05`，2026-11-26）：
 * 都是「第一/二轮修完之后换个形态又错」，或「分流带出的新谎报」。
 *
 * 这一节的主判据是**两条路径逐字段对拍**（`AC-19`）——单条判据只能钉一个点，
 * 对拍能一次性钉住「有无 rg 给不同答案」这一整类形态。
 */
describe('grep 第三轮对抗审查（AC-19 / AC-20）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  /** 同一入参跑两遍（rg 路径 / 兜底路径），把 `output` 逐字段比。 */
  const 对拍 = async (repo: string, input: Record<string, unknown>): Promise<{ rg: unknown; 兜底: unknown }> => {
    const a = await grepTool.run({ ...input, path: repo })
    setRgProbe(() => false)
    const b = await grepTool.run({ ...input, path: repo })
    setRgProbe(undefined)
    return {
      rg: (a as { output: unknown }).output,
      ...((): { 兜底: unknown } => ({ 兜底: (b as { output: unknown }).output }))(),
    }
  }

  it('[AC-19] ★ 尾巴 `after` 不越界、不吐幻影空行（文件以换行结尾是常态）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'x.txt'), 'a\nhit\nb\n', 'utf8')
    const { rg, 兜底 } = await 对拍(repo, { pattern: 'hit', context_after: 2 })
    expect((rg as { matches: { after?: string[] }[] }).matches[0]?.after, 'rg 只给 b').toEqual(['b'])
    expect(兜底, '★ 兜底不许把 `split` 末尾的空串当一行').toEqual(rg)
  })

  it('[AC-19] ★ **三连命中 + context=2**：命中行只是「不算上下文」，不是「窗口到此为止」', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'r.txt'), 'l1\nl2\nhit3\nhit4\nhit5\nl6\nl7\n', 'utf8')
    const { rg, 兜底 } = await 对拍(repo, { pattern: 'hit', context: 2 })
    expect(兜底, '★ 两条路必须同一答案（第一版兜底遇命中行 break ⇒ 分叉）').toEqual(rg)
    // 顺带钉住语义本身：hit5 的前两行窗口里，l2 距离 3 太远、hit3/hit4 是命中行 ⇒ 只剩空
    const 五 = (rg as { matches: { lineNumber: number; before?: string[] }[] }).matches.find((m) => m.lineNumber === 5)
    expect(五?.before, 'hit5 前两行是 hit3/hit4（命中行）⇒ 空').toEqual([])
  })

  it('[AC-19] ★ `multiline` + `after`：从**结束行**算距离（两条路一致）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\ngamma\ndelta\n', 'utf8')
    const { rg, 兜底 } = await 对拍(repo, { pattern: 'alpha\\nbeta', multiline: true, context_after: 1 })
    expect((rg as { matches: { after?: string[] }[] }).matches[0]?.after, '结束行是 2 ⇒ after 是 gamma').toEqual(['gamma'])
    expect(兜底, '★ 两条路一致').toEqual(rg)
  })

  it('[AC-19] ★ 模式**以换行结尾**时 `after` 不多跳一行（那个换行不占行）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\ngamma\ndelta\n', 'utf8')
    const { rg, 兜底 } = await 对拍(repo, { pattern: 'alpha\\n', multiline: true, context_after: 1 })
    expect((rg as { matches: { after?: string[] }[] }).matches[0]?.after, '吃掉行尾换行 ⇒ after 从 beta 起').toEqual(['beta'])
    expect(兜底, '★ 两条路一致').toEqual(rg)
  })

  it('[AC-19] ★ `multiline` 的**前文**不把前一段匹配的后半行当上下文', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'X\nA1\nB1\nY\nA2\nB2\n', 'utf8')
    const { rg, 兜底 } = await 对拍(repo, { pattern: 'A.\\nB.', multiline: true, context_before: 2 })
    expect(兜底, '★ 两条路一致（第一版兜底把 B1 当上下文给了第二条）').toEqual(rg)
  })

  it('[AC-20] ★ 聚合模式的 `offset` 是**分页**，不许报「结果已截断」', async () => {
    const repo = await tempRepo()
    for (const n of ['a', 'b', 'c']) await writeFile(join(repo, `${n}.ts`), 'needle\n', 'utf8')
    const r = await grepTool.run({ pattern: 'needle', path: repo, output_mode: 'count', offset: 1 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: unknown[]; files: number; truncated: boolean; notice?: string }
      expect(o.counts, '第二页：3 个文件跳 1 个').toHaveLength(2)
      expect(o.truncated, '★ 分页不是截断（第一版拿 `截.length < 总` 判 ⇒ 谎报）').toBe(false)
      expect(o.notice ?? '', '不许说「已截断」').not.toContain('已截断')
      expect(o.files, 'files 报全量').toBe(3)
    }
  })

  it('[AC-20] ★ 聚合模式**真的**截断时仍然要说（对照组，别把谎报修成漏报）', async () => {
    const repo = await tempRepo()
    for (const n of ['a', 'b', 'c']) await writeFile(join(repo, `${n}.ts`), 'needle\n', 'utf8')
    const r = await grepTool.run({ pattern: 'needle', path: repo, output_mode: 'count', head_limit: 1 })
    if (r.kind === 'success') {
      const o = r.output as { truncated: boolean; notice?: string }
      expect(o.truncated).toBe(true)
      expect(o.notice ?? '').toContain('已截断')
    }
  })
})

/** **第三轮的剩余缺口**（`AC-21`）：分流带出的回归 + 几处「改坏不红」的判据空洞。 */
describe('grep 第三轮剩余缺口（AC-21）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  it('[AC-21] ★ 聚合模式也要**非 UTF-8 补扫**：同一个 GBK 文件，content 能搜到 ⇒ count 不许说 0', async () => {
    const repo = await tempRepo()
    // 「中文」的 GBK 字节是 D6 D0 CE C4；`<meta charset=gbk>` 是文件自己说的
    const 头 = Buffer.from('<meta charset="gbk">\n', 'utf8')
    const 正文 = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a])
    await writeFile(join(repo, 'gbk.html'), Buffer.concat([头, 正文]))
    const content = await grepTool.run({ pattern: '中文', path: repo })
    expect(content.kind).toBe('success')
    if (content.kind === 'success') expect((content.output as { total: number }).total, 'content 能搜到').toBeGreaterThan(0)
    const 计数 = await grepTool.run({ pattern: '中文', path: repo, output_mode: 'count' })
    expect(计数.kind).toBe('success')
    if (计数.kind === 'success') {
      expect((计数.output as { total: number }).total, '★ count 必须给出同一个答案（分流后曾漏掉补扫）').toBeGreaterThan(0)
    }
  })

  it('[AC-21] ★ 搜索根不存在 ⇒ **两条路都报错**（兜底不许 success + 0 命中）', async () => {
    const 不存在 = join(tmpdir(), 'daluo-gg-不存在的目录-xyz')
    const rg路径 = await grepTool.run({ pattern: 'x', path: 不存在 })
    expect(rg路径.kind, 'rg 那条路一直是 error').toBe('error')
    setRgProbe(() => false)
    const 兜底 = await grepTool.run({ pattern: 'x', path: 不存在 })
    expect(兜底.kind, '★ 兜底也必须 error（success+0 会被读成「仓库里没这个词」）').toBe('error')
  })

  it('[AC-21] ★ 聚合模式也是 `-e` 传模式（`-` 开头模式在 count 下同样不许当选项）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'flags.txt'), '--files is a flag name\n', 'utf8')
    const r = await grepTool.run({ pattern: '--files', path: repo, output_mode: 'count' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect((r.output as { total: number }).total, '★ 聚合路径的 -e 此前没判据').toBe(1)
  })

  it('[AC-21] ★ 兜底聚合的 head_limit：截「条目」（文件数）而不是截命中数', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    for (const n of ['a', 'b', 'c']) await writeFile(join(repo, `${n}.ts`), 'needle\nneedle\n', 'utf8')
    const r = await grepTool.run({ pattern: 'needle', path: repo, output_mode: 'count', head_limit: 2 })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { counts: unknown[]; files: number; total: number; truncated: boolean }
      expect(o.counts, 'head_limit=2 ⇒ 列 2 个文件').toHaveLength(2)
      expect(o.files, 'files 报全量').toBe(3)
      expect(o.total, '★ 计数是全量的（3 文件 × 2 处 = 6），不是截断后的 4').toBe(6)
      expect(o.truncated).toBe(true)
    }
  })

  it('[AC-21] ★ 兜底 multiline 的 dotAll（`s`）要真生效：`alpha.beta` 能跨行命中', async () => {
    setRgProbe(() => false)
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'alpha\nbeta\n', 'utf8')
    const r = await grepTool.run({ pattern: 'alpha.beta', path: repo, multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect((r.output as { total: number }).total, '★ 删掉 s 标志时这里必须红').toBe(1)
  })
})

/** **第三轮的最后三条**（`AC-22`）：`line` 契约、submatches 展开、CRLF。 */
describe('grep 第三轮收尾（AC-22）', () => {
  afterEach(() => {
    setRgProbe(undefined)
  })

  const 对拍 = async (repo: string, input: Record<string, unknown>): Promise<void> => {
    const a = await grepTool.run({ ...input, path: repo })
    setRgProbe(() => false)
    const b = await grepTool.run({ ...input, path: repo })
    setRgProbe(undefined)
    expect((b as { output: unknown }).output, '★ 有无 rg 必须给同一个答案').toEqual((a as { output: unknown }).output)
  }

  it('[AC-22] ★ `line` 的契约 = **起始行内容**（不是整段匹配块、也不是匹配片段）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'A1\nB1A2\nB2\n', 'utf8')
    const r = await grepTool.run({ pattern: 'A.\\nB.', path: repo, multiline: true })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') {
      const o = r.output as { matches: { lineNumber: number; line: string }[] }
      expect(o.matches.map((m) => [m.lineNumber, m.line])).toEqual([
        [1, 'A1'],
        [2, 'B1A2'], // 第二段从第 2 行的 A2 起 ⇒ 给**整行** B1A2（不是片段 A2）
      ])
    }
  })

  it('[AC-22] ★ 相邻的两段 multiline 命中：content 的 total 必须与 count 一致（rg 会合并成一个事件）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'm.txt'), 'A1\nB1A2\nB2\n', 'utf8')
    const content = await grepTool.run({ pattern: 'A.\\nB.', path: repo, multiline: true })
    const 计数 = await grepTool.run({ pattern: 'A.\\nB.', path: repo, multiline: true, output_mode: 'count' })
    const 内容数 = content.kind === 'success' ? (content.output as { total: number }).total : -1
    const 计数数 = 计数.kind === 'success' ? (计数.output as { total: number }).total : -1
    expect(内容数, '★ 此前 rg 把两段合并成一个事件 ⇒ content 报 1、count 报 2，自相矛盾').toBe(2)
    expect(计数数).toBe(内容数)
  })

  it('[AC-22] ★ CRLF 文件：`beta$` 两条路同一答案（JS 的 `m` 把 \\r 当行终止符，rg 不认）', async () => {
    const repo = await tempRepo()
    await writeFile(join(repo, 'crlf.txt'), 'alpha\r\nbeta\r\n', 'utf8')
    await 对拍(repo, { pattern: 'beta$', multiline: true })
  })
})

// **`glob` 对抗性测试挖出的 2 条**（`U-14`，2026-11-27）：
// ① 第一版把 `execFile` 的原始 error 上抛，模型看到一整条 argv（还夹着它没写过的默认排除），
//    也看不出是 pattern 非法 / 路径不存在 / 没权限 —— 与 `bash` 的 `exit code: ENOENT` 同一类；
// ② 默认排除是**工具自己**加的，不声明的话「该目录下的 glob 返回空」会被读成「那里没有文件」。
describe('[AC-31] glob 的错误归因与默认排除（U-14）', () => {
  async function 夹具(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-glob-'))
    dirs.push(dir)
    await mkdir(join(dir, 'node_modules'), { recursive: true })
    await writeFile(join(dir, 'node_modules', 'x.ts'), 'x')
    await writeFile(join(dir, 'a.ts'), 'a')
    return dir
  }

  it('★ 路径不存在 ⇒ 说「搜索路径不存在」并点出那个路径（不许端 rg 的 argv）', async () => {
    const dir = await 夹具()
    const r = await globTool.run({ pattern: '*', path: join(dir, 'nope') })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 不许出现 `Command failed: rg …`').not.toContain('Command failed')
    expect(r.message, '★ 不许把默认排除端出来').not.toContain('node_modules')
    expect(r.message).toContain('搜索路径不存在')
    expect(r.message, '★ 要点出是哪个路径').toContain(join(dir, 'nope'))
  })

  it('★ 非法 glob 模式 ⇒ 说「模式写错了」并给合法例子', async () => {
    const dir = await 夹具()
    const r = await globTool.run({ pattern: '[', path: dir })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message).not.toContain('Command failed')
    expect(r.message).toContain('模式写错')
    expect(r.message, '★ 要给一条能抄的例子').toMatch(/\*\*\/\*/u)
  })

  it('★ 空结果且 pattern 点名了 `node_modules` ⇒ **必须说破**被默认排除挡掉了', async () => {
    const dir = await 夹具()
    const r = await globTool.run({ pattern: 'node_modules/**', path: dir })
    expect(r.kind).toBe('success')
    if (r.kind !== 'success') return
    const o = r.output as { files: string[]; notice?: string }
    expect(o.files, '默认排除仍然生效（这是有意保留的）').toEqual([])
    expect(o.notice, '★ 不说破的话模型会以为「那里没有文件」').toContain('默认排除')
    expect(o.notice).toContain('node_modules')
  })

  it('对照组：真没有匹配时**不许**冒出「被默认排除挡了」（那是假阳性）', async () => {
    const dir = await 夹具()
    const r = await globTool.run({ pattern: '**/*.nomatch', path: dir })
    expect(r.kind).toBe('success')
    if (r.kind !== 'success') return
    const o = r.output as { files: string[]; notice?: string }
    expect(o.files).toEqual([])
    expect(o.notice, '★ rg 的多个 --glob 是「或」关系，混着用会假阳性').toBeUndefined()
  })

  it('对照组：有命中时不许加任何 notice（零噪音）', async () => {
    const dir = await 夹具()
    const r = await globTool.run({ pattern: '**/*.ts', path: dir })
    if (r.kind !== 'success') return
    const o = r.output as { files: string[]; notice?: string }
    expect(o.files.length).toBeGreaterThan(0)
    expect(o.notice).toBeUndefined()
  })
})

// **批测挖出的 glob 兜底两条**（`U-22`，2026-11-27）：与 rg 路径**口径分叉**。
// 兜底路径在没有 ripgrep 的机器上才是默认路径，而它此前既不说「路径不存在」，也不说「默认排除挡了」。
describe('[AC-41] glob 兜底路径要与 rg 同口径（U-22）', () => {
  afterEach(() => setRgProbe(undefined))

  it('★ 兜底：搜索路径不存在 ⇒ **error**（不许回 success 空）', async () => {
    setRgProbe(async () => false)
    const r = await globTool.run({ pattern: '**/*.ts', path: join(tmpdir(), 'daluo-不存在-xyz') })
    expect(r.kind, '★ rg 路径会报「搜索路径不存在」，兜底却是 success [] —— 分叉').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('不存在')
  })

  it('★ 兜底：pattern 点名了被排除目录 ⇒ 必须说清「兜底不进入它们」', async () => {
    setRgProbe(async () => false)
    const dir = await mkdtemp(join(tmpdir(), 'daluo-fb-'))
    dirs.push(dir)
    await writeFile(join(dir, 'a.ts'), 'a')
    const r = await globTool.run({ pattern: 'node_modules/**', path: dir })
    expect(r.kind).toBe('success')
    if (r.kind !== 'success') return
    const o = r.output as { files: string[]; notice?: string }
    expect(o.files).toEqual([])
    expect(o.notice, '★ 不说破的话「查不到」会被读成「没有」').toContain('不进入')
  })
})

// **`U-30` 跨工具契约**：审查者点名「所有测试都只验『工具 X 对自己的输入做了什么』，
// 没有一条验『工具 A 的输出原样进工具 B』」。这两条就是补这个切面。
describe('[AC-50] glob / grep 的输出能直接喂给 read_file（U-30）', () => {
  it('★ glob 三种 path 形态的输出，**每一条**都能被 read_file 读到', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-xt-'))
    dirs.push(dir)
    await mkdir(join(dir, 'sub'), { recursive: true })
    await writeFile(join(dir, 'a.txt'), 'A\n', 'utf8')
    await writeFile(join(dir, 'sub', 'b.txt'), 'B\n', 'utf8')
    // 三种形态（都以 `cwd: dir` 为会话工作目录）：绝对目录 / `.` / 相对子目录
    for (const [名, pathArg] of [['绝对', dir], ['.', '.'], ['相对子目录', 'sub']] as const) {
      const r = await globTool.run({ pattern: '**/*.txt', path: pathArg, cwd: dir })
      expect(r.kind, `${名}: glob 失败`).toBe('success')
      if (r.kind !== 'success') throw new Error(`${名}: glob 失败 ${String((r as { message?: string }).message ?? '')}`)
      const files = (r.output as { files: string[] }).files
      expect(files.length, `${名}: 一个都没找到`).toBeGreaterThan(0)
      for (const f of files) {
        // **判据落在 read_file 上**：glob 给的路径必须能原样读回来
        const rd = await readFileTool.run({ path: f, cwd: dir })
        expect(rd.kind, `★ glob 给的 ${JSON.stringify(f)} 喂给 read_file 成了 ${rd.kind}`).toBe('success')
      }
    }
  })

  it('★ 落在会话工作目录**外面**的文件 ⇒ glob 返回绝对路径（不是拼错的相对路径）', async () => {
    const 外 = await mkdtemp(join(tmpdir(), 'daluo-out-'))
    dirs.push(外)
    await writeFile(join(外, 'x.txt'), 'X\n', 'utf8')
    const r = await globTool.run({ pattern: '**/*.txt', path: 外 })
    expect(r.kind).toBe('success')
    if (r.kind !== 'success') throw new Error('glob 失败')
    const files = (r.output as { files: string[] }).files
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      expect(isAbsolute(f), `★ 外部文件必须给绝对路径，否则下游按 cwd 解析会指错（得到 ${JSON.stringify(f)}）`).toBe(true)
      const rd = await readFileTool.run({ path: f })
      expect(rd.kind).toBe('success')
    }
  })
})
