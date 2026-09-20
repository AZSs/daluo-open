/**
 * 把第 5 轮（定向诊断）结果**逐字搬运**进 `.scratch/serve-public/cloud-bwrap-evidence.md`。
 * 与 collect-evidence.mjs 同纪律：内容来自原始 JSON，不手抄。
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const reportPath = '/tmp/diag-report5.json'
if (!existsSync(reportPath)) {
  console.error(`缺 ${reportPath}（先跑第 5 轮并从容器取回）`)
  process.exit(2)
}
const r = JSON.parse(readFileSync(reportPath, 'utf8'))
const cell = (s) => String(s ?? '').replace(/\n/g, ' ⏎ ').replace(/\|/g, '\\|').slice(0, 400) || '—'
const one = (o) => (o && typeof o === 'object' ? `${o.out ?? ''}${o.errout ? ` ／ err: ${o.errout}` : ''}${o.err ? ` ／ spawn: ${o.err}` : ''}` : String(o))

const lines = []
lines.push('')
lines.push('## 第 5 轮：`probeUnshare()` 为什么不过——部署那轮的定向诊断（2026-09-20 12:3x）')
lines.push('')
lines.push('**现象**：线上 `/chat` 的 bash 工具返回「已拒绝执行：本环境要求 OS 沙箱（DALUO_REQUIRE_SANDBOX=1），')
lines.push('但本次没有沙箱——bwrap 形状起不来……」。REQUIRE 门（fail-closed）正常，但**链没有落到第二档 `unshare`**。')
lines.push('')
lines.push('**先排除的一条**：`/usr` 与 `/tmp` **都不是独立挂载点**（第 2 轮 mountinfo：40 行挂载表里只有')
lines.push('`/usr/sbin/docker-init`、`/usr/local/bin/dockerd-entrypoint.sh`、`/usr/lib/modules/…` 三个文件是）')
lines.push('⇒ 「栅栏只 remount 根、覆盖不到 /usr」这个猜想**不成立**。')
lines.push('')
lines.push('**结论：`mount -o remount,ro /` 在本容器被拒（`mount: /: permission denied.`）。**')
lines.push('栅栏立不起来 ⇒ 探针的主动验证如实判负（`exit 4` = `UNSHARE_FENCE_FAILED`）⇒ 第二档永不入选。')
lines.push('')
lines.push('> **与 bwrap 那条是同一个根因**：bwrap 的 `--bind` 挂在 `MS_REMOUNT` 那一步，这里挂在 `mount -o remount,ro /`')
lines.push('> ——**本容器禁止对既有挂载做 MS_REMOUNT**。两个后端、同一处内核级限制，两个不同的表现面。')
lines.push('')
lines.push('### 环境（实测原文）')
lines.push('')
lines.push('| 项 | 值 |')
lines.push('|---|---|')
for (const k of Object.keys(r.env)) lines.push(`| ${k} | ${cell(one(r.env[k]))} |`)
lines.push('')
lines.push('### 用例（逐条）')
lines.push('')
lines.push('| # | 用例 | 结果 | stdout / stderr（原文） |')
lines.push('|---|---|---|---|')
r.cases.forEach((c, i) => {
  const verdict = c.status === 0 ? '✔ 通过' : `✘ 失败 (${c.status === null ? 'spawn-fail' : c.status})`
  const body = [c.out, c.errout, c.err ? `spawn: ${c.err}` : ''].filter((x) => x !== undefined && x !== '').join(' ／ ')
  lines.push(`| ${i + 1} | ${cell(c.name)} | ${verdict} | ${cell(body)} |`)
})
lines.push('')
lines.push('**读法**（U1 是决定性的一条）：`1-bind-OK` ⇒ bind 没问题；`2-remount-FAIL` + `mount: /: permission denied.`')
lines.push('⇒ 卡在 remount；`5-USR-WRITABLE`、`6-ROOT-WRITABLE` ⇒ 根树仍可写（栅栏确实没立起来，探针判负是对的）。')
lines.push('U3（去掉 remount 那条）单独退出 **4** = 探针自带的 `UNSHARE_FENCE_FAILED` —— 栅栏检查按设计工作。')
lines.push('`--propagation private` 与 PATH 均无关（U2 去掉前缀参数同样失败；`which unshare` = `/usr/bin/unshare`）。')
lines.push('')

appendFileSync('.scratch/serve-public/cloud-bwrap-evidence.md', `${lines.join('\n')}\n`)
console.log(`证据已追加：${lines.length} 行`)
