/**
 * 临时：量一次「两轮纯文本对话到底发了几个请求」，用来判断 e2e 里 `请求数` 是不是个稳的判据。
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const pty = require('node-pty')
const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms) })

const dir = await mkdtemp(join(tmpdir(), 'daluo-probe-'))
const home = await mkdtemp(join(tmpdir(), 'daluo-probe-home-'))
const rec = join(dir, 'rec.jsonl')
await writeFile(rec, '', 'utf8')

const mock = spawn(process.execPath, [join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs'), 'text'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: process.env.PATH, MOCK_LLM_RECORD: rec },
})
const port = await new Promise((res) => {
  mock.stdout.on('data', (c) => { const m = /127\.0\.0\.1:(\d+)/.exec(String(c)); if (m) res(Number(m[1])) })
})
const term = pty.spawn(process.execPath, [CLI, 'tui', '--trust'], {
  name: 'xterm-256color', cols: 110, rows: 34, cwd: dir,
  env: {
    PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', XDG_CONFIG_HOME: join(home, '.config'),
    DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`, DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
  },
})
let out = ''
term.onData((d) => { out += d })
const 去色 = (s) => s.replace(/\u001b\[[0-9;]*m/g, '')
const waitFor = async (pred, ms, label) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (pred(去色(out.slice(out.lastIndexOf('\x1b[?2026h'))))) return
    await sleep(50)
  }
  throw new Error(`等不到 ${label}`)
}
const 计数 = async () => (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).length

await waitFor((s) => s.includes('daluo TUI ·'), 40_000, '面板')
for (const 句 of ['第一条：查缓存', '第二条：查缓存']) {
  term.write(句)
  await sleep(250)
  term.write('\r')
  await waitFor((s) => s.includes(`你> ${句}`), 15_000, `提交 ${句}`)
  await waitFor((s) => s.includes('干完了。'), 25_000, '收尾')
  console.log('提交后立刻计数 =', await 计数())
}
await sleep(3000)
console.log('静置 3s 后计数 =', await 计数())
const bodies = (await readFile(rec, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).body)
for (const [i, b] of bodies.entries()) {
  console.log(`--- #${i + 1} model=${b.model} n=${b.messages.length} roles=${b.messages.map((m) => m.role).join(',')} 末条=${JSON.stringify(String(b.messages.at(-1)?.content).slice(0, 40))}`)
}
term.kill()
mock.kill()
