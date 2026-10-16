/**
 * 真 pty 冒烟：Ctrl+C 语义（spec/agent-complete.md G1「一次中断、两次退出」）。
 * **scratch**。判据靠 mock 的 `hang` 档（接了连接永不应答）把回合钉在「运行中」。
 *
 * 关键鉴别：ink 默认（`exitOnCtrlC: true`）**第一次 Ctrl+C 就会退出**。
 * 所以「第一次按完还活着」本身就是「不再走 ink 默认路」的判别式；
 * 第二次按才退出 ⇒ 两按语义真的接上了。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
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
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-ctrl-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-ctrl-home-'))
  const mock = await startMock('hang')
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: 100, rows: 30, cwd,
    env: {
      PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color',
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
      DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
      DALUO_LLM_TIMEOUT_MS: '600000', // 别让超时替我们收场——要量的就是中断
    },
  })
  let out = ''
  let exited = null
  term.onData((d) => { out += d })
  term.onExit(({ exitCode }) => { exited = exitCode })
  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(50) }
    throw new Error(`等不到「${label}」；尾部：\n${JSON.stringify(out.slice(-500))}`)
  }

  try {
    await waitFor(() => out.includes('daluo TUI ·'), 30_000, '面板渲染')
    term.write('慢慢想')
    await sleep(200)
    term.write('\r')
    await waitFor(() => out.includes('运行中'), 10_000, '进入运行中')
    console.log('✓ 回合进行中（mock 挂着不应答，状态栏 = 运行中）')

    const 第一次标记 = out.length
    term.write('\x03')
    await sleep(2500)
    console.log(`  第一次 Ctrl+C 后仍在运行（没退出）：${exited === null}  ← 判别式：ink 默认这里就退出了`)
    const 中断段 = out.slice(第一次标记)
    console.log(`  状态栏出现过「已中断…」：${中断段.includes('已中断')}`)
    console.log(`  ★ 中断真的落到 runner（回合收尾，不再有「运行中」收尾残留）：${!/运行中[^]*$/.test(中断段.slice(-200))}`)

    term.write('\x03')
    await waitFor(() => exited !== null, 10_000, '第二次 Ctrl+C 退出')
    console.log(`✓ 第二次 Ctrl+C → 退出，exitCode=${exited}`)
    console.log(`  alt-screen 退出序列 ×${(out.match(/\x1b\[\?1049l/g) ?? []).length}`)
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
