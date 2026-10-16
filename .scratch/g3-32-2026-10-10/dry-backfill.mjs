/** 从 land-g3-32.sh 里抠出回填用的 python heredoc，在隔离 worktree 里干跑（LAND_HASH=deadbee）。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const SH = '/Users/zhangzhi/Documents/myproject/daluo-handoff/land-g3-32.sh'
const DRY = '/tmp/g332-dry'
const sh = readFileSync(SH, 'utf8')

const OPEN = "python3 - <<'PY'"
const i = sh.indexOf(OPEN)
if (i < 0) {
  console.error('!! 找不到 heredoc 起始')
  process.exit(1)
}
// heredoc 起止行是 `python3 - <<'PY' || { ... }`，正文从该行之后的第一个换行开始
const start = sh.indexOf('\n', i) + 1
const end = sh.indexOf('\nPY\n', start)
if (end < 0) {
  console.error('!! 找不到 heredoc 结束')
  process.exit(1)
}
const py = sh.slice(start, end + 1)
writeFileSync('/tmp/g332-dry-backfill.py', py)
console.log(`已抽出 ${py.split('\n').length} 行 python，准备干跑`)

const out = execFileSync('python3', ['/tmp/g332-dry-backfill.py'], {
  cwd: DRY,
  env: { ...process.env, LAND_HASH: 'deadbee' },
  encoding: 'utf8',
})
console.log(out)
