/**
 * 截帧（scratch，不进仓库判据）：刀62「`/danger` 在 TUI 里开关危险模式」的真帧。
 *
 * 与 `tui-shot.mjs` 同一套：真 pty 起 TUI，按步打字，把**每一步收尾后的那一帧**单独落盘。
 * 这一步不需要模型出手（`/danger` 只碰装配期那份可变状态 + 一条确认），所以 mock 只答 `/models`。
 *
 * 用法：node .scratch/danger-shot.mjs <前缀> [cols] [rows]
 *   产出 <前缀>-1-confirm.ansi / -2-on.ansi / -3-status.ansi / -4-off.ansi（各带 .txt 去色版）
 */
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const 前缀 = process.argv[2] ?? '/tmp/daluo-danger'
const COLS = Number(process.argv[3] ?? 110)
const ROWS = Number(process.argv[4] ?? 34)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function startMock() {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'm' }] }))
    })
  })
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ port: server.address().port, close: () => server.close() })))
}

/** 去色并把光标定位换成换行：够看清「哪一行写了什么」。 */
const 文本化 = (s) =>
  s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, (m) => (m.endsWith('H') || m.endsWith('f') ? '\n' : ''))

/**
 * **整屏回放**：ink 逐帧画的是**差量**，`末帧` 只是最后那一点点变化（常常只有状态栏一行）。
 * 要看清「屏上此刻长什么样」，得像终端那样把整流喂进一个 headless 终端，再读它的缓冲区。
 */
async function 回放(整流) {
  const { Terminal } = (await import('@xterm/headless')).default
  const t = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true })
  await new Promise((res) => t.write(整流, res))
  const 行 = []
  for (let i = 0; i < t.buffer.active.length; i += 1) 行.push(t.buffer.active.getLine(i)?.translateToString(true) ?? '')
  t.dispose()
  return 行.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
}

async function main() {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-danger-'))
  const home = await mkdtemp(join(tmpdir(), 'daluo-danger-home-'))
  const mock = await startMock()
  const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
    name: 'xterm-256color', cols: COLS, rows: ROWS, cwd,
    env: {
      PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', XDG_CONFIG_HOME: join(home, '.config'),
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${mock.port}/v1`, DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
    },
  })
  let out = ''
  term.onData((d) => { out += d })
  const 末帧 = () => {
    const 止 = out.lastIndexOf('\x1b[?2026l')
    if (止 < 0) return out
    const 起 = out.lastIndexOf('\x1b[?2026h', 止)
    return 起 < 0 ? out.slice(0, 止) : out.slice(起, 止)
  }
  const waitFor = async (pred, ms, label) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (pred(末帧())) return; await sleep(50) }
    throw new Error(`等不到「${label}」；末帧：${JSON.stringify(文本化(末帧()).slice(-800))}`)
  }
  const 存 = async (名) => {
    const 帧 = 末帧()
    await writeFile(`${前缀}-${名}.ansi`, 帧, 'utf8')
    await writeFile(`${前缀}-${名}.txt`, await 回放(out), 'utf8')
    console.log(`✓ ${名}：${帧.length} 字节`)
  }
  try {
    await waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板起来')
    await sleep(600)

    term.write('/danger'); await sleep(300); term.write('\r')
    await waitFor((s) => s.includes('开启危险模式'), 20_000, '确认条')
    await sleep(400); await 存('1-confirm')

    term.write('y')
    await waitFor((s) => /⚠ 危险 · /.test(s), 20_000, '状态栏记号')
    await sleep(400); await 存('2-on')

    term.write('/status'); await sleep(300); term.write('\r')
    await waitFor((s) => s.includes('危险模式'), 20_000, '/status 里的那一行')
    await sleep(400); await 存('3-status')
    term.write('\u001b'); await sleep(400)

    term.write('/danger'); await sleep(300); term.write('\r')
    await waitFor((s) => s.includes('危险模式已关闭'), 20_000, '关闭回执')
    await sleep(400); await 存('4-off')
  } finally {
    try { term.kill() } catch { /* ignore */ }
    mock.close()
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

main().then(() => process.exit(0), (e) => { console.error('✗', e.message); process.exit(1) })
