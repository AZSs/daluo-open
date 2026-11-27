/**
 * **对抗审查提示器**（`U-28`）：闸拦住你时，它给出**该跑的那条命令**而不是一句「请去审查」。
 *
 * 为什么要有它：闸只能证明「你没写记录」，逼不动「你真的去请了敌对视角」。
 * 把「该审哪些文件、拿去问什么」直接生成出来，人只需要复制粘贴 —— 摩擦越小，越可能真做。
 *
 * 用法：
 *   npm run adversarial:prompt            # 自上个发布标签以来**还没被台账覆盖**的必做面文件
 *   npm run adversarial:prompt -- --all   # 不看台账，列出全部变更过的必做面文件
 */
import { 台账路径, 在必做面, 被覆盖 } from './adversarial-log.ts'
import { 读台账 } from './check-adversarial-log.ts'
import { 变更文件, 上个标签 } from './check-adversarial-log.ts'

function main(): void {
  const 根 = process.cwd()
  const 全部 = process.argv.includes('--all')
  const 文件 = 变更文件()
  const 台账 = 读台账(根)
  const 面内 = 文件.filter(在必做面)
  const 缺 = 全部 || 台账 === undefined
    ? 面内
    : 面内.filter((f) => !台账.entries.some((e) => 被覆盖(f, e)))

  if (缺.length === 0) {
    console.log(`✓ 自 ${上个标签() || '(无标签)'} 以来${String(面内.length)} 个必做面文件变更都已被台账覆盖 —— 没有待审的。`)
    return
  }

  const 标 = 上个标签() || '(无标签)'
  console.log(`自 ${标} 以来有 ${String(缺.length)} 个必做面文件${全部 ? '' : '**还没被台账覆盖**'}：\n`)
  for (const f of 缺) console.log(`  · ${f}`)

  const 提问 = [
    '你是**对抗性审查者**（只读仓库；可在 /tmp 写夹具并运行）。任务：**证伪**下列改动的「已经对了」。',
    '',
    `## 本次要审的文件（自 ${标} 以来的变更）`,
    '',
    ...缺.map((f) => `- \`${f}\``),
    '',
    '## 请重点找这三类（这个项目里反复出现的）',
    '',
    '1. **「返回 success 但事实不对」**：工具说成了，磁盘/进程/状态其实不对。',
    '2. **「错误消息让人误判」**：裸 argv、裸状态码、把 A 说成 B —— 模型据此会做错动作。',
    '3. **「修一个坏一个」**：这次改动与**旧契约**冲突吗？（`spec/` 里对本工具承诺过什么？）',
    '',
    '## 怎么真跑',
    '',
    '直接 import 工具对象、造真夹具、跑真命令；每条结论给 `文件:行号` 或探针原始输出。',
    '判据在 `packages/core/test/`（改了哪个工具就找它的 `.test.ts`）。',
    '',
    '## 请回答',
    '',
    '1. 最严重的 3 条（现象 → 复现命令 → 后果 → 根因）。',
    '2. **判据强度**：把我这处改动逐个改坏，现有判据会不会红？点名**不红**的。',
    '3. 结论：`可以合并` / `仍需修改（只列 P0/P1）`。',
  ].join('\n')

  const 文件路径 = '/tmp/adversarial-prompt.md'
  console.log(`\n把下面这条提问写到 ${文件路径}，然后跑：\n`)
  console.log(`cat > ${文件路径} <<'EOF'`)
  console.log(提问)
  console.log('EOF')
  console.log('')
  console.log(
    `timeout 660 claude -p "$(cat ${文件路径})" --permission-mode default `
    + '--allowedTools "Read,Grep,Glob,Bash(node*),Bash(npx vitest*),Bash(ls*),Bash(printf*),Bash(mkdir*),Bash(git diff*)" '
    + '--output-format text',
  )
  console.log(`\n审完把结论写进 ${台账路径}（rounds 是真的轮次，findings/fixed 是真实数字，evidence 填 ${文件路径} 或提交哈希）。`)
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) main()
