/**
 * 真 pty 冒烟：`@` 文件提及（刀10）。**scratch**。
 * 用法：node .scratch/tui-mention-smoke.mjs
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')
const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startMock(mode) {
  const script = join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')
  const child = spawn(process.execPath, [script, mode], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH } })
  const port = await new Promise((res, rej) => {
    let b = ''
    const t = setTimeout(() => rej(new Error(`mock-llm 未就绪：${b}`)), 10_000)
    child.stdout.on('data', (c) => { b += c.toString(); const m = /127\.0\.0\.1:(\d+)/.exec(b); if (m) { clearTimeout(t); res(Number(m[1])) } })
    child.on('exit', (code) => rej(new Error(`mock-llm 提前退出 code=${code}`)))
  })
  return { port, close: () => { child.kill() } }
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-mention-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-mention-home-'))
  // 造几个文件：含同名不同目录、以及 .daluo（应被排除）
  await writeFile(join(cwd, 'alpha.ts'), 'a', 'utf8')
  await mkdir(join(cwd, 'src', 'tui'), { recursive: true })
  await writeFile(join(cwd, 'src', 'tui', 'app.ts'), 'a', 'utf8')
  await mkdir(join(cwd, '.daluo', 'sessions'), { recursive: true })
  await writeFile(join(cwd, '.daluo', 'sessions', 'hidden.jsonl'), 'a', 'utf8')
  const mock = await startMock('text')
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: 110, rows: 34, cwd,
    env: {
      PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color',
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
      DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
    },
  })
  let out = ''
  let exited = null
  term.onData((d) => { out += d })
  term.onExit(({ exitCode }) => { exited = exitCode })
  const 末帧 = () => out.slice(out.lastIndexOf('\x1b[?2026h')).replace(/\u001b\[[0-9;]*m/g, '')
  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(50) }
    throw new Error(`等不到「${label}」；末帧：\n${JSON.stringify(末帧().slice(-600))}`)
  }

  try {
    await waitFor(() => out.includes('daluo TUI ·'), 30_000, '面板渲染')
    console.log('✓ 面板起来（此时**还没**索引文件——懒加载）')

    // ① 敲 `@` → 懒加载索引 → 弹候选
    term.write('看下 @')
    await waitFor(() => /@(alpha\.ts|src\/tui\/app\.ts)/.test(末帧()), 15_000, '@ 候选列表')
    const f1 = 末帧()
    console.log(`✓ 敲 @ 弹候选（懒加载了索引）：alpha=${f1.includes('@alpha.ts')} app=${f1.includes('@src/tui/app.ts')}`)
    console.log(`  ★ .daluo 下的隐藏文件没进候选（git ignore 感知 / SKIP_DIRS）：${!f1.includes('hidden.jsonl')}`)
    console.log(`  列表画在输入区上方且不影响输入内容：${/看下 @/.test(f1)}`)

    // ② 继续打字过滤（basename 前缀命中）
    term.write('app')
    await sleep(400)
    const f2 = 末帧()
    console.log(`✓ 输入 @app 收窄到 src/tui/app.ts：${f2.includes('@src/tui/app.ts')}`)
    console.log(`  alpha.ts 已不在候选里：${!f2.includes('@alpha.ts')}`)

    // ③ Tab 采纳 → 整段替换成 `@src/tui/app.ts ` 并留光标在后面
    term.write('\x09')
    await sleep(400)
    const f3 = 末帧()
    console.log(`✓ Tab 采纳后输入框是完整路径：${/看下 @src\/tui\/app\.ts/.test(f3)}`)
    console.log(`  采纳后列表收起：${!/@alpha\.ts/.test(f3)}`)

    // ④ 接着打字不受影响，Enter 提交给模型（提及只是文本）
    term.write('讲一下')
    await sleep(250)
    term.write('\r')
    await waitFor(() => 末帧().includes('干完了。'), 20_000, '模型回复')
    console.log(`✓ 提交后模型回话（提及就是普通文本，不特殊处理）：${末帧().includes('干完了。')}`)
    const f4 = 末帧().replace(/\r?\n/g, '')
    console.log(`  消息区里能看到完整那句（带路径）：${f4.includes('@src/tui/app.ts') && f4.includes('讲一下')}`)

    // ⑤ Esc 关列表不清输入
    term.write('@a')
    await waitFor(() => 末帧().includes('@alpha.ts'), 5_000, '再弹候选')
    term.write('\x1b')
    await sleep(300)
    const f5 = 末帧()
    console.log(`✓ Esc 关列表但保留输入（输入框还是 @a）：${/> @a/.test(f5)}`)
    console.log(`  列表确实收了：${!f5.includes('▸ @')}`)

    term.write('\x03')
    await waitFor(() => exited !== null, 10_000, 'Ctrl+C 退出')
    console.log(`✓ 退出，exitCode=${exited}`)
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
