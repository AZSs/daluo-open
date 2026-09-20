// 变异验证（util-linux unshare 后端，spec/sandbox.md 演进「第二批」）：六道修法每条都要能被违反样本打红。
// 规矩（CLAUDE.md）：闸不能红等于没闸；锚点必须真命中且唯一、红必须是**它该红的那条**、
// 失配=记败并停（不许先印「全红」再崩）、还原后逐字节一致。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const 沙箱 = 'packages/core/src/agent/tools/sandbox.ts'
const bash = 'packages/core/src/agent/tools/bash.ts'
const 测 = 'packages/core/test/agent/tools/sandbox-unshare.test.ts'
const 文件 = [沙箱, bash]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 变异 = [
  {
    名: '① 丢 -o ro（退成 COW 变体 X4——根可写，写了会消失而不是 EROFS，栅栏没了）',
    文件: 沙箱,
    找: "    'mount -o ro -t overlay overlay -o lowerdir=/,upperdir=/tmp/.daluo-sb-up/u,workdir=/tmp/.daluo-sb-up/w /tmp/.daluo-sb-root',\n    ...(opts.readOnly === true ? [] : [`mount --bind ${workspace} /tmp/.daluo-sb-root${workspace}`]),",
    换为: "    'mount -t overlay overlay -o lowerdir=/,upperdir=/tmp/.daluo-sb-up/u,workdir=/tmp/.daluo-sb-up/w /tmp/.daluo-sb-root',\n    ...(opts.readOnly === true ? [] : [`mount --bind ${workspace} /tmp/.daluo-sb-root${workspace}`]),",
    该红: /EROFS|COW|零 MS_REMOUNT/,
  },
  {
    名: '② unshare 被标成 full（把 partial 当 full 用——spec 明令禁止）',
    文件: 沙箱,
    找: "  unshare: 'partial',",
    换为: "  unshare: 'full',",
    该红: /partial|如实标/,
  },
  {
    名: '③ 生产链退回单档（云端获救路径被删）',
    文件: 沙箱,
    找: "  linux: ['bwrap', 'unshare'],",
    换为: "  linux: ['bwrap'],",
    该红: /生产链/,
  },
  {
    名: '④ 路径门被删（workspace 含引号/空格/`$` 直插 bash -c——注入面 reopen）',
    文件: 沙箱,
    找: "  if (!/^[A-Za-z0-9/._-]+$/.test(workspace) || workspace === '') {\n    throw new Error(`sandbox(unshare): 工作区路径含无法安全内联进脚本的字符：${JSON.stringify(workspace)}`)\n  }",
    换为: '  void workspace',
    该红: /要抛|路径门/,
  },
  {
    名: '⑤ 验证探针的拒写检查被删（「能起进程」冒充「栅栏立起来了」）',
    文件: 沙箱,
    找: "    `if touch /usr/.daluo-sb-deny 2>/dev/null; then rm -f /usr/.daluo-sb-deny; exit ${UNSHARE_FENCE_FAILED}; fi`,\n",
    换为: '',
    该红: /拒写|栅栏/,
  },
  {
    名: '⑦ unshare 档失败原因被吞（回到第 5 轮诊断之前：拒门只看得见第一档的错）',
    文件: 沙箱,
    找: "      failures.push(`unshare 验证探针未过——${lastUnshareDetail ?? probeFailureDetail('unshare')}`)\n",
    换为: '',
    该红: /吞|两档|permission denied/,
  },
  {
    名: '⑧ 丢 bind /dev（第 8 轮必要件①——ro 新根里 /dev/null 只读，一切重定向全断）',
    文件: 沙箱,
    找: "    'mount --bind /dev /tmp/.daluo-sb-root/dev',\n    'mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp',",
    换为: "    'mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp',",
    该红: /必要件|bind \/dev/,
  },
  {
    名: '⑨ 丢新 proc（第 8 轮必要件②——/proc/self 不存在，工具面大量坏死）',
    文件: 沙箱,
    找: "    'mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp',\n    'mount -t proc proc /tmp/.daluo-sb-root/proc',",
    换为: "    'mount -t tmpfs tmpfs /tmp/.daluo-sb-root/tmp',",
    该红: /必要件|proc/,
  },
  {
    名: '⑥ bash 的 partial 档位说明被删（降级静默）',
    文件: bash,
    找: "  const partialTier = launch.kind === 'unshare' ? `\\n[沙箱：${launch.detail ?? 'unshare·partial'}]` : ''",
    换为: "  const partialTier = ''",
    该红: /哪档|partialTier/,
  },
]

const 跑 = () => {
  try {
    return { 码: 0, out: execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

const 基线 = 跑()
console.log(`基线（未变异）：${基线.码 === 0 ? '✓ 绿' : '✗✗ 基线就红了'}  ${概要(基线.out)}`)
let 全对 = 基线.码 === 0
try {
  for (const m of 变异) {
    const 次数 = 原[m.文件].split(m.找).length - 1
    if (次数 !== 1) {
      全对 = false
      console.log(`✗✗ 锚点失配（命中 ${次数} 次，期望 1）——该变异没跑：${m.名}`)
      break
    }
    writeFileSync(m.文件, 原[m.文件].replace(m.找, m.换为))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    const 红对 = m.该红.test(out)
    if (!红 || !红对) 全对 = false
    console.log(`${红 && 红对 ? '✓ 红对' : 红 ? '✗✗ 红了但不是该红的那条' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 一致 = 文件.every((f) => readFileSync(f, 'utf8') === 原[f])
  console.log(`\n已还原：逐字节一致 = ${一致}`)
  console.log(全对 ? `结论：${变异.length} 条变异全红、且每条红的正是它该红的判据 ✓` : '结论：有问题，见上面 ✗✗')
}
