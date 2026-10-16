/** 只抽取 land-g3-32.sh 里的回填 python heredoc 并做语法编译自证（不跑）。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const SH = '/Users/zhangzhi/Documents/myproject/daluo-handoff/land-g3-32.sh'
const sh = readFileSync(SH, 'utf8')
const OPEN = "python3 - <<'PY'"
const i = sh.indexOf(OPEN)
if (i < 0) {
  console.error('!! 找不到 heredoc 起始')
  process.exit(1)
}
const start = sh.indexOf('\n', i) + 1
const end = sh.indexOf('\nPY\n', start)
if (end < 0) {
  console.error('!! 找不到 heredoc 结束')
  process.exit(1)
}
const py = sh.slice(start, end + 1)
writeFileSync('/tmp/g332-heredoc.py', py)
execFileSync('python3', ['-m', 'py_compile', '/tmp/g332-heredoc.py'], { encoding: 'utf8' })
console.log(`✓ 回填 heredoc 编译通过（${py.split('\n').length} 行）`)
