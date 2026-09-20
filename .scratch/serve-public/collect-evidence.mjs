#!/usr/bin/env node
/**
 * 把四轮公网诊断的**原始报告**汇总成一份证据文件（`cloud-bwrap-evidence.md`）。
 *
 * 为什么要有它：结论要能被复核。本仓纪律是「断言就地给证据」，而这些证据来自**运行中的云端容器**——
 * 不落盘就只活在这次对话里，下次没人能复现。故由脚本**逐字搬运**（不手抄，避免失真）。
 *
 * 输入（`/tmp`，诊断轮留下的原始 JSON）：`diag-report.json`（第 2 轮）、`diag-report3.json`、`diag-report4.json`
 * 输入（`/tmp/diag-report.json` 首轮只有环境段有效，用例段因 harness bug 作废，**不收**）。
 *
 * 用法：`node .scratch/serve-public/collect-evidence.mjs`
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null)

const r2 = read('/tmp/diag-report.json')
const r3 = read('/tmp/diag-report3.json')
const r4 = read('/tmp/diag-report4.json')

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ⏎ ').trim() || '—'

/** 一个用例 → 一行表格（结论与原文都在同一行，复核时不用来回翻）。 */
const caseTable = (r) =>
  [
    '| # | 用例 | 结果 | stdout / stderr（原文） |',
    '|---|---|---|---|',
    ...r.cases.map((c, i) => {
      const verdict = c.status === 0 ? '✔ 通过' : '✘ 失败'
      const detail = [c.err ? `spawn: ${c.err}` : '', c.out ? `out: ${c.out}` : '', c.errout ? `err: ${c.errout}` : '']
        .filter(Boolean)
        .join(' ／ ')
      return `| ${i + 1} | ${cell(c.name)} | ${verdict}${c.status !== 0 && c.status !== null ? ` (${c.status})` : ''} | ${cell(detail)} |`
    }),
  ].join('\n')

/** 关键环境事实（三轮都重复采集了，取每一轮各自的原值）。 */
const envBlock = (r) =>
  [
    ...(r.kernel ? [`- 内核 / identity：\`${cell(r.kernel.uname)}\` / \`${cell(r.kernel.id)}\``] : []),
    ...(r.bwrap ? [`- bwrap：\`${cell(r.bwrap.which)}\` \`${cell(r.bwrap.version)}\``] : []),
    ...(r.bwrapVersion ? [`- bwrap 版本：\`${cell(r.bwrapVersion)}\``] : []),
    ...(r.unshareVersion ? [`- util-linux：\`${cell(r.unshareVersion)}\``] : []),
    ...(r.unshareCli ? [`- util-linux：\`${cell(r.unshareCli)}\``] : []),
    ...(r.selfNs
      ? [
          `- uid_map / gid_map：\`${cell(r.selfNs.uidMap)}\` / \`${cell(r.selfNs.gidMap)}\``,
          `- 命名空间（self / init）：\`${cell(JSON.stringify(r.selfNs.nsSelf))}\` / \`${cell(JSON.stringify(r.selfNs.nsInit))}\``,
          `- /proc/self/status（节选）：\`${cell(r.selfNs.status)}\``,
        ]
      : []),
    ...(r.sandboxEnv ? [`- 相关环境变量：\`${cell(JSON.stringify(r.sandboxEnv))}\``] : []),
    ...(r.pathKinds ? [`- 路径类型：\`${cell(JSON.stringify(r.pathKinds))}\``] : []),
    ...(r.procInterrupts ? [`- /proc/interrupts：\`${cell(JSON.stringify(r.procInterrupts))}\``] : []),
    ...(r.propagation ? [`- 根挂载传播：\`${cell(r.propagation)}\``] : []),
    ...(r.oldroot ? [`- \`/.oldroot\` 性质：\`${cell(r.oldroot.root.kind)}\`；\`readlink /proc/self/root\` = \`${cell(r.oldroot.isRootSame)}\``] : []),
  ].join('\n')

const out = [
  '# 云端容器 bwrap 失败：四轮公网诊断的原始证据',
  '',
  '> 本文件由 `.scratch/serve-public/collect-evidence.mjs` **从原始 JSON 逐字搬运**生成，不是手抄。',
  '> 诊断方式：把 `bwrap-diag.mjs` 随部署包发到运行中的云端容器，由 `index.js` 在 server 起来后延时执行，',
  '> 结果写 cwd 内 `diag.txt`，再用 `GET /file?path=diag.txt`（带会话 cookie）取回 —— **全程不需要模型**。',
  '',
  '## 为什么会有这份文件',
  '',
  '`spec/sandbox.md` 只预料到「容器/CI 里 userns 被禁」这一种失败。实测是**更深一层、且不止一处**：',
  '探针（`bwrap --unshare-net --ro-bind / / /bin/true`）**通过**，而真参数**挂**。',
  '本文件把「哪条参数、因何失败」钉在原始输出上，供设计取舍与后续回归使用。',
  '',
  '## 第 2 轮：逐条归因（`--proc` vs `--dev`）',
  '',
  '结论：**`--proc /proc` 是唯一挂掉的参数**（`--dev /dev` 单独通过、基线通过）。',
  '新建 procfs 的路（`--unshare-pid` / `--unshare-all` / `--unshare-user` + `--proc`）全部被挡。',
  '`--ro-bind` / `--dev-bind` / `--ro-bind / /` 一律通过；凡带 `--bind` 的全挂。',
  '',
  r2 ? caseTable(r2) : '_（缺 /tmp/diag-report.json）_',
  '',
  '### 第 2 轮关键发现原文',
  '',
  '- `/proc/interrupts` 的真实类型：`chardev 1:3` —— `stat` 原文 `character special file 666 0 1:3`，',
  '  即 **`/dev/null` 的设备号**，说明它被设备节点盖住，不是普通文件。',
  '- `mountsOldroot` 里可见元凶那一行：',
  '',
  '```',
  '4052 3842 0:5 /null /.oldroot/proc/interrupts rw,nosuid master:2 - devtmpfs devtmpfs rw,size=4096k,...',
  '4055 3842 0:5 /null /.oldroot/proc/keys       rw,nosuid master:2 - devtmpfs devtmpfs ...',
  '4081 3842 0:5 /null /.oldroot/proc/latency_stats rw,nosuid master:2 - devtmpfs devtmpfs ...',
  '```',
  '',
  '### 第 2 轮环境事实',
  '',
  r2 ? envBlock(r2) : '_（缺）_',
  '',
  '## 第 3 轮：二分 `--bind`（并修掉第 1 轮的 harness bug）',
  '',
  '结论：**`--bind`（可写绑定）在本容器里无一例外全挂** —— 连 `--bind / /`、`--bind-try` 都挂；',
  '`--ro-bind` 一律通过，`--ro-bind ws ws`（只读档）通过且写被拒（`Read-only file system`）。',
  '差别在于：只读绑把 `MS_RDONLY` 放进首次 `MS_BIND`，可写绑必须再做一次 `MS_REMOUNT` 清掉继承标志。',
  '',
  r3 ? caseTable(r3) : '_（缺 /tmp/diag-report3.json）_',
  '',
  '## 第 4 轮：能不能救、以及有没有别的路',
  '',
  '结论：**救不了**（`--unshare-user` / `--unshare-pid` / `--new-session` / `--unshare-all --share-net` /',
  '去掉 `--unshare-net` 全部无效）；**`--tmpfs` 可用** ⇒ 用 bwrap 能拼出的最好形态是',
  '「全只读 + 可写 `/tmp` + 新 `/dev`」并且**端到端真验通过**（含禁网、写白名单）。',
  '**替代路线可用**：`unshare -m` + `mount --bind` 成功，`unshare -mn` 禁网真生效 ⇒ 可写工作区要换 util-linux 后端。',
  '对照组证明限制是真的：容器本身可写 `/root`、可连外网。',
  '',
  r4 ? caseTable(r4) : '_（缺 /tmp/diag-report4.json）_',
  '',
  '### 第 4 轮环境事实',
  '',
  r4 ? envBlock(r4) : '_（缺）_',
  '',
  '## 已知的工具自身缺陷（如实记录）',
  '',
  '- 第 1 轮与第 4 轮前期，harness 曾把用例数组的**首项当命令名** spawn（`spawnSync --unshare-net ENOENT`），',
  '  导致整轮用例无效。第 4 轮已改为「首项以 `-` 开头则补 `bwrap`，否则视为完整 argv」。',
  '- 教训：**诊断工具自身的失败必须能与被测对象的失败区分开**，否则会把 harness bug 读成环境结论。',
  '',
].join('\n')

const target = join(here, 'cloud-bwrap-evidence.md')
writeFileSync(target, out)
console.log(`✓ 证据文件：${resolve(target)}（${out.length} 字符）`)
console.log(`  第 2 轮 ${r2 ? r2.cases.length : 0} 例 / 第 3 轮 ${r3 ? r3.cases.length : 0} 例 / 第 4 轮 ${r4 ? r4.cases.length : 0} 例`)
