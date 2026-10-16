/**
 * 真 pty 冒烟：多行输入区（刀8）+ Ctrl+C 语义。**scratch，不进仓库判据**。
 * 用法：node .scratch/tui-pty-smoke.mjs
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

/** 起 mock LLM（独立进程；见 exit-code-e2e.test.ts 顶部那段坑）。 */
async function startMock(mode, recordFile) {
  const script = join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')
  const child = spawn(process.execPath, [script, mode], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, ...(recordFile ? { MOCK_LLM_RECORD: recordFile } : {}) },
  })
  const port = await new Promise((res, rej) => {
    let buf = ''
    const t = setTimeout(() => rej(new Error(`mock-llm 未就绪：${buf}`)), 10_000)
    child.stdout.on('data', (c) => {
      buf += c.toString()
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf)
      if (m) { clearTimeout(t); res(Number(m[1])) }
    })
    child.on('exit', (code) => rej(new Error(`mock-llm 提前退出 code=${code}`)))
  })
  return { port, close: () => { child.kill() } }
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-pty-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-pty-home-'))
  const record = join(cwd, 'rec.jsonl')
  const mock = await startMock(process.argv[2] ?? 'text', record)
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: 100, rows: 30, cwd,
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

  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (pred()) return true
      await sleep(50)
    }
    throw new Error(`等不到「${label}」；实际输出尾部：\n${JSON.stringify(out.slice(-600))}`)
  }

  try {
    await waitFor(() => out.includes('daluo TUI ·'), 30_000, '面板渲染')
    console.log('✓ 面板起来了')
    console.log(`  alt-screen 进入序列 ×${(out.match(/\x1b\[\?1049h/g) ?? []).length}`)
    console.log(`  bracketed paste 开启 ×${(out.match(/\x1b\[\?2004h/g) ?? []).length}`)

    // ① 多行输入：输入 → Ctrl+J（`\n`）→ 再输入 → Enter 提交
    term.write('第一行')
    await sleep(120)
    term.write('\n') // Ctrl+J
    await sleep(120)
    term.write('第二行')
    await sleep(200)
    const beforeSubmit = out.length
    console.log(`  多行编辑后仍停在输入区（未误提交）：${exited === null}`)
    term.write('\r') // Enter 提交
    await waitFor(() => out.includes('❯ 第二行'), 15_000, '提交后的 user 行')
    console.log('✓ Enter 提交；消息区出现 `❯ 第一行` / `❯ 第二行`：',
      out.includes('❯ 第一行'), out.includes('❯ 第二行'))

    await waitFor(() => out.includes('干完了。'), 20_000, 'mock 回复')
    console.log('✓ 回合收尾（mock 回复上屏）')
    await sleep(300)
    const bodies = (await readFile(record, 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    const 主请求 = bodies.map((b) => b.body.messages).find((ms) => ms.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('第一行')))
    const 提交原文 = 主请求?.find((m) => m.role === 'user' && m.content.includes('第一行'))?.content
    console.log('✓ mock 收到的提交原文：', JSON.stringify(提交原文))
    console.log(`  ★ 换行保住了（是同一段多行 prompt）：${提交原文 === '第一行\n第二行'}`)

    // ② 长粘贴折叠：bracket paste 10 行 → 应折成占位符、不提交；Enter 才提交且展开
    const 大段 = Array.from({ length: 12 }, (_, i) => `P${i + 1}`).join('\n')
    const 提交数 = bodies.length
    term.write(`\x1b[200~${大段}\x1b[201~`)
    await sleep(400)
    const 折了吗 = out.includes('[粘贴 #1 +12 行]')
    console.log(`✓ bracket paste 折成原子占位符：${折了吗}`)
    console.log(`  粘贴本身没触发提交（未出现新的 user 行）：${!out.includes('❯ P1')}`)
    console.log('  屏幕上只有单行占位符、没铺开 12 行：', !/\n\s+P1\b/.test(out.slice(-2000)))
    term.write('\r')
    await sleep(1500)
    const bodies2 = (await readFile(record, 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    const 新提交 = bodies2.map((b) => b.body.messages).find((ms) => ms.some((m) => m.role === 'user' && m.content.includes('P1')))?.find((m) => m.role === 'user' && m.content.includes('P1'))?.content
    console.log('✓ 提交时展开回原文：', JSON.stringify(String(新提交).slice(0, 40)), '…')
    console.log(`  ★ 展开后 12 行完整（=== 原粘贴）：${新提交 === 大段}`)
    console.log(`  提交数从 ${提交数} 变 ${bodies2.length}`)
    await waitFor(() => out.includes('干完了。'), 20_000, '第二轮收尾').catch(() => {})

    // ③ 空闲 Ctrl+C → 退出 + alt screen 恢复
    await sleep(300)
    term.write('\x03')
    await waitFor(() => exited !== null, 10_000, 'Ctrl+C 退出')
    console.log(`✓ 空闲 Ctrl+C 退出，exitCode=${exited}`)
    console.log(`  alt-screen 退出序列 ×${(out.match(/\x1b\[\?1049l/g) ?? []).length}`)
    console.log(`  退出后回主屏（不是留在 alt screen）：${out.includes('\x1b[?1049l')}`)
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
