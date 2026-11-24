/**
 * 脚本化的 mock LLM（**必须跑在独立进程里**——见 `exit-code-e2e.test.ts` 顶部那段说明）。
 *
 * 用法：`node mock-llm.mjs <mode>`；就绪后在 stdout 打一行 `mock-llm ready http://127.0.0.1:<port>/v1`。
 *
 * mode：
 * - `text`    —— 每次请求都回一句正常文本（run 会正常收尾）
 * - `tool`    —— 每次请求都要求调一次 bash（模型永不收尾 ⇒ 由轮次预算收场）
 * - `tool-then-text` —— **第一次**要一条会打印两行的 bash，之后回正常文本（`G2-44` 的
 *   命令流端到端判据要的是「命令真跑过**且**这一轮正常收尾」）
 * - `tool-big` —— **第一次**要一条打 12 行 `LINE-<n>` 的 bash，之后回正常文本（刀13 工具卡正文的
 *   折叠/展开判据：12 行 > 折叠阈值 5，且末行只在展开后可见——正负两句断言都落在同一屏上）
 * - `tool-twice` —— **前两次**各要一条 bash（`echo PERM-1` / `echo PERM-2`），之后回正常文本。
 *   刀67 的「本会话总是允许」判据用：第二次调用到同一个工具时**不该再弹确认条**
 *   （要两次独立调用，`tool-then-text` 只给一次）
 * - `tool-same-twice` —— **前两次**要**同一条** bash（打印 `PERM-DONE`），之后回正常文本。
 *   刀67b 的「总是允许（写进设置）」判据用：持久规则的范围是那条**命令**，所以要同一条命令跑两次
 *   （与 `tool-twice` 构成对照：会话授予按工具记、持久规则按命令前缀记）
 * - `reasoning` —— **真 SSE**：先吐 6 片 `reasoning_content`（`THINK-1\n` … `THINK-6\n`），再吐正文，
 *   最后一帧带 `finish_reason` 与 usage（刀15 思维链判据：6 行 > 折叠阈值 3，末行只在 `Ctrl+O` 后可见）。
 *   **为什么这条必须真 SSE**：思维链增量只存在于流式通道（`client.ts` 的 `reasoning_content` 分片），
 *   一次性 JSON 响应也会发一次 reasoning 增量，但那样「先想后答」的次序就测不出来了
 * - `ask`     —— **第一次**要模型调 `ask_user_question`（两个候选：pnpm / npm），拿到工具结果后
 *   回一句带那段结果的话。刀58 的提问层判据用：屏上要出现问题与选项，按键之后模型要**收到**回答
 * - `guardian-review` —— 审查请求恒回 `review`；会话请求先要一条 `echo GUARD-OK`。刀58 的
 *   「Guardian 拿不准 → 当场问人」判据用：屏上要出现确认条，按 y 之后命令输出才出现
 * - `truncated-tool-args` —— 同 `bad-tool-args`，但 `finish_reason` 是 **`length`**
 *   （GitHub issue #9：输出被 max_tokens 截断）。判据靠这一档把「截断」与「采样手抖」分开：
 *   前者宿主**不该**自动重试，后者该重试。
 * - `hang`    —— 接了连接但**永不应答**（确定性触发首字节超时）
 * - `slow`    —— 拖 `MOCK_LLM_DELAY_MS` 毫秒再回正常文本（刀20 的**完成通知**判据要用：
 *   通知的闸门是「这一轮够久」，只有真拖过阈值才测得出「够久才响」这件事）
 * - `md`      —— 回一段 markdown：一个长段落（`M31段落…`）+ 一个代码块（`const MARK31 = 'X…'`，
 *   150 个 X）。刀31 的按宽折行判据用：80 列下这两处都得折，且续行要留在栅格上
 *   （段落续行缩到正文列、代码框续行的 `│ ` 不能丢）
 * - `table`   —— 回一张 3 列表（`说明` 列长到超出可用宽）。刀33 的判据用：超宽时按列折、
 *   竖线逐行对齐（`MARK33` 是只此一处的记号）
 * - `tool-slow` —— 第一次请求要一条 `sleep ${MOCK_LLM_SLEEP_S}`（默认 4s）的 bash，之后回正常文本：
 *   TUI 状态栏「⏱ bash 3.4s」与并行计数的判据用（工具要**真跑几秒**）
 * - `tool-huge` —— 第一次请求要一条打 **60 行** `BIG-<n>` 的 bash：折叠/展开/搜索坐标系判据用
 * - `tool-parallel` —— 第一次请求要**两个** `sleep`（3s / 5s）的 bash：并行工具的「⏱ 2 个」判据用
 * - `tool-background` —— 第一次请求要一条**后台** bash，之后回正常文本：issue #48 的判据用。
 *   缺省是 `run_in_background: true`；设 `MOCK_LLM_BG_TIMEOUT_MS` 改走「前台跑、超时自动转后台」
 *   （`G2-18`，需配 `MOCK_LLM_BG_CWD`）；`MOCK_LLM_SLEEP_S` 是后台命令时长；
 *   `MOCK_LLM_BG_PID_FILE` 让命令把自己的 pid 写进去（判据据此验「进程真的没了」）
 *
 * 记录（`MOCK_LLM_RECORD=<文件>`）：把这些请求的 body 逐行追加进去（JSONL）。
 * **所有 mode 通用**，不设就完全不影响行为。TUI 那条端到端判据靠它把「用户到底提交了什么」
 * 从 mock 侧拿成事实——而不是去相信屏幕上重绘出来的那几帧 ANSI。
 *
 * `MOCK_LLM_USAGE_STEP=<n>`（刀50）：`prompt_tokens` 记成 `n × 请求里的 messages 条数`，
 * 而不是恒 5。**这是「上下文水位 vs 本轮累加」那条判据的前提**：一轮多步工具调用时，
 * 每次请求的 prompt 都不相同（上下文只追加）——固定 5 的话两种口径都读出 `5 × 步数` 这种巧合值，
 * 分不开「最后一步」与「全部相加」。不设就说 5（既有判据一个字都不动）。
 *
 * `MOCK_LLM_MODELS=a,b,c`（刀16 `/model` 面板）：`GET /models` 回一份 OpenAI 形状的清单。
 * **不设就 404**——这正是「提供方没有 /models」的真实情形（spec/session-model.md 决策 2：
 * 探不到不是错误，但面板要把原因写出来），所以失败路径不必另造一个 mode。
 */
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'

const mode = process.argv[2] ?? 'text'
const recordFile = process.env.MOCK_LLM_RECORD
const models = (process.env.MOCK_LLM_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
/** `slow` 模式：这一轮里**已经拖过一次**了（只拖第一个请求，见下面那条注释）。 */
let 已拖过 = false
/** 记录请求 body（可选）：TUI 端到端判据靠它拿「用户提交的原文」，见文件头。 */
function record(body) {
  if (!recordFile) return
  try { appendFileSync(recordFile, `${JSON.stringify({ body: JSON.parse(body) })}\n`) } catch { /* 记录失败不该影响应答 */ }
}
/**
 * 回给客户端的 usage（刀50）。缺省 `prompt_tokens: 5`（既有判据都按这个数写）。
 * 设了 `MOCK_LLM_USAGE_STEP` ⇒ `step × messages.length`：模拟「上下文只追加」的真实形状，
 * 让「最后一次请求」与「本轮累加」是两个不同的数。
 */
function usageFor(body) {
  const step = Number(process.env.MOCK_LLM_USAGE_STEP ?? '0')
  if (!Number.isFinite(step) || step <= 0) return { prompt_tokens: 5, completion_tokens: 5 }
  let n = 0
  try { n = JSON.parse(body).messages.length } catch { n = 0 }
  return { prompt_tokens: step * Math.max(1, n), completion_tokens: 5 }
}

const server = createServer((req, res) => {
  if (mode === 'hang') return // 故意不响应
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    // `GET /models`（刀16）：**先于 record**——它没有 body，记进去只是一行空 JSON。
    if ((req.url ?? '').replace(/\?.*$/u, '').endsWith('/models')) {
      if (models.length === 0) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'no /models on this provider' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: models.map((id) => ({ id })) }))
      return
    }
    record(body)
    let message = { role: 'assistant', content: '干完了。' }
    let finish = 'stop'
    // **Guardian 审查**也是走这个 mock 的（CLI 装配有 LLM 就挂 guardian，`spec/plugin-system.md` 决策 6）：
    // 它要的是一段 JSON 判定，回自然语言会被判成「审查结论不可用」⇒ 高风险工具直接**被拦**。
    // 判据里遇到过一次（负控当场红了才发现 --stream 那条其实是假装跑过命令）。
    //
    // **`guardian-review` 要排除在这条兜底之外**（刀58 当场抓到）：这条恒回 `approve`，而那个 mode
    // 存在的意义就是「裁决 = review」。被兜底吃掉时的表现极具误导性——审查请求**确实发出了**、
    // 屏上却一路放行，看起来像 Guardian 没挂上，实际是有人替它答了「安全」。
    if (mode !== 'guardian-review' && body.includes('outcome') && body.includes('approve|deny|review')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"outcome":"approve","reason":"只读打印"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } }))
      return
    }
    // 刀15：思维链 + 正文的**真 SSE**（帧格式同 `packages/core/test/llm/streaming.test.ts` 的桩）。
    // 思维链在先、正文在后——与 provider 的真实次序一致，「先想后答」才测得出来。
    if (mode === 'reasoning') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const 帧 = (delta, extra = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`
      for (let i = 1; i <= 6; i++) res.write(帧({ reasoning_content: `THINK-${i}\n` }))
      res.write(帧({ content: '想完了，答案是 42。' }))
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (mode === 'md') {
      // 刀31：正文里两处都会超宽——长段落（续行该缩到正文列）与长代码行（续行该补 `│ `）。
      // `M31段落` / `MARK31` 都是只此一处的记号，判据靠它们定位（不用 `X` 之类会撞车的字符）。
      message = {
        role: 'assistant',
        content: [
          `M31段落${'很长的段落正文'.repeat(12)}`,
          '',
          '```ts',
          `const MARK31 = '${'X'.repeat(150)}'`,
          '```',
        ].join('\n'),
      }
    }
    if (mode === 'long') {
      // 刀80：一条**高过一屏**的回答（34 行终端下消息区只有 29 行）——判「滚动位置读数」得有东西可滚。
      // `LONG-<n>` 只在这里出现，判据靠它定位最后一行（`LONG-40` 上屏 = 这一轮画完了）。
      message = {
        role: 'assistant',
        // 用**列表**而不是裸换行：markdown 的软换行会把连续几行并成一段，列表项才是「一行一项」
        content: ['先看结果：', '', ...Array.from({ length: 40 }, (_, i) => `- LONG-${i + 1}`)].join('\n'),
      }
    }
    if (mode === 'stream-long') {
      // 刀84：**真流式**的一份长回答（40 个列表项 ≈ 44 行，34 行终端下高过一屏）。
      // 判「翻着历史时新内容到了」必须有「翻到一半内容还在往里长」这件事，一次性回复做不到
      // （回复落地时视口早已吸底，`follow` 也是 true）。步长用 `MOCK_LLM_STEP_MS` 调。
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const 帧 = (delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
      const 步 = Number(process.env.MOCK_LLM_STEP_MS ?? '60')
      res.write(帧({ content: '先看结果：\n\n' }))
      let i = 1
      const tick = () => {
        if (i > 40) {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 40 } })}\n\n`)
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        res.write(帧({ content: `- LONG-${i}\n` }))
        i += 1
        setTimeout(tick, 步)
      }
      setTimeout(tick, 步)
      return
    }
    if (mode === 'table') {
      // 刀33：一张 3 列表，`说明` 列会远超出 80 列的可用宽（判据：折行后列不许散、竖线逐行对齐）。
      // `MARK33` 只此一处，判据靠它定位并核对「折行没吃字」。
      message = {
        role: 'assistant',
        content: [
          '| 名称 | 说明 | 状态 |',
          '| --- | --- | --- |',
          `| 甲 | MARK33 ${'很长的说明文字'.repeat(9)} | 待办 |`,
          '| 乙 | 短 | 完成 |',
        ].join('\n'),
      }
    }
    if (mode === 'guardian-review') {
      // 刀58：Guardian `review` → 人工确认。审查请求恒回 `review`（真实现场：只读命令因为带 `.env`
      // 字样被判「拿不准」）；会话请求先要一条 `echo GUARD-OK`，拿到工具结果后收尾。
      // 判据要的是「屏上真的弹出确认条、按 y 之后命令**真跑了**」——所以输出里那串字只在真跑时出现。
      if (body.includes('你是安全审查器')) {
        message = { role: 'assistant', content: '{"outcome":"review","reason":"会读 .env 的元数据"}' }
      } else {
        let 工具结果
        try { 工具结果 = JSON.parse(body).messages.find((m) => m.role === 'tool') } catch { 工具结果 = undefined }
        if (工具结果 === undefined) {
          message = {
            role: 'assistant',
            content: '先跑一条只读命令。',
            tool_calls: [{ id: 'g1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo GUARD-OK' }) } }],
          }
          finish = 'tool_calls'
        } else {
          message = { role: 'assistant', content: '工具跑完了。' }
        }
      }
    }
    if (mode === 'ask') {
      // 刀58（TUI 的提问层）：**第一次**要模型调 `ask_user_question`（带两个候选），
      // 拿到工具结果之后回正常文本。判据要的是「屏上真出现了问题与选项、按键真的答回了模型」——
      // 所以第二轮的文本里带上工具结果那一段（模型看到的就是它）。
      let 工具结果
      try { 工具结果 = JSON.parse(body).messages.find((m) => m.role === 'tool') } catch { 工具结果 = undefined }
      if (工具结果 === undefined) {
        message = {
          role: 'assistant',
          content: '先确认一下用哪个包管理器。',
          tool_calls: [{
            id: 'q1', type: 'function', function: {
              name: 'ask_user_question',
              arguments: JSON.stringify({
                question: '用哪个包管理器？',
                options: [{ label: 'pnpm', description: '快、省磁盘' }, { label: 'npm', description: '随处都有' }],
              }),
            },
          }],
        }
        finish = 'tool_calls'
      } else {
        const 答 = typeof 工具结果.content === 'string' ? 工具结果.content : JSON.stringify(工具结果.content)
        message = { role: 'assistant', content: `收到：${答}` }
      }
    }
    if (mode === 'open-file') {
      // issue #89（TUI 预览面）：第一次让模型调 `open_file`（路径/行号由 env 给），拿到工具结果后收尾。
      // 判据要看的是「预览面真的开了、输入区还能打字、Esc 能关」——所以这里只负责触发一次真工具调用。
      let 工具结果
      try { 工具结果 = JSON.parse(body).messages.find((m) => m.role === 'tool') } catch { 工具结果 = undefined }
      if (工具结果 === undefined) {
        message = {
          role: 'assistant',
          content: '好，我打开给你看。',
          tool_calls: [{
            id: 'of1',
            type: 'function',
            function: {
              name: 'open_file',
              arguments: JSON.stringify({
                path: process.env.MOCK_LLM_OPEN_FILE,
                ...(process.env.MOCK_LLM_OPEN_LINE ? { line: Number(process.env.MOCK_LLM_OPEN_LINE) } : {}),
              }),
            },
          }],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '已经打开了。' }
      }
    }
    if (mode === 'bad-tool-args') {
      // GitHub issue #5 的原始形态：模型要调工具，但 `arguments` **不是合法 JSON**
      // （真实事故里是 600+ 字中文长参数被截断）。要的是「agent 在解析处停下并以
      // `code: model-output / retryable: true` 结束」，而不是落 unknown。
      message = {
        role: 'assistant',
        content: '我来提交一下',
        tool_calls: [{
          id: 'c1',
          type: 'function',
          // 截断的 JSON：少了收尾的 `"}`。**不写全**在别处也出现过——这里是故意的坏样本。
          function: { name: 'bash', arguments: '{"command": "echo BADJSON' },
        }],
      }
      finish = 'tool_calls'
    }
    if (mode === 'truncated-tool-args') {
      // GitHub issue #9 的形态：参数坏**是因为输出到上限被切断**，不是采样手抖。
      // 与 `bad-tool-args` 的唯一差别就是 `finish_reason` 从 `tool_calls` 变 `length`
      // ——判据要证明的正是「这一个字段能把两种处置分开」。
      message = {
        role: 'assistant',
        content: '我来提交一下（说到一半）',
        tool_calls: [{
          id: 't1',
          type: 'function',
          function: { name: 'bash', arguments: '{"command": "echo TRUNCATED' },
        }],
      }
      finish = 'length'
    }
    if (mode === 'tool') {
      let n = 0
      try { n = JSON.parse(body).messages.length } catch { n = 0 }
      message = {
        role: 'assistant',
        content: '继续跑',
        tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo x' }) } }],
      }
      finish = 'tool_calls'
    }
    if (mode === 'tool-twice') {
      // 刀67：「本会话总是允许」要的是**同一个工具的第二次调用不再问**——所以这一档恰恰要**两次**
      // 独立的 bash 调用（各自一个 tool 结果），而非一次。按已回来的 tool 结果数分派：
      // 0 → 第一条、1 → 第二条、≥2 → 正常收尾。
      //
      // 命令用 `awk` 而不是 `echo`：`echo` 在只读安全白名单里（`SAFE_READONLY_PROGRAMS`），
      // `workspace` 档下**一律自动放行**，根本弹不出确认条。输出那串字也刻意**不写全**在命令里
      // （`"PERM-" 1 "-DONE"` 拼出来）⇒ 判据里裸断言 `PERM-1-DONE` 只可能来自真跑，
      // 不会撞上工具行里那条命令摘要（同 `tool-then-text` 那条的 `$$` 手法）。
      let 工具条数 = 0
      try { 工具条数 = JSON.parse(body).messages.filter((m) => m.role === 'tool').length } catch { 工具条数 = 0 }
      const 命令 = 工具条数 === 0
        ? `awk 'BEGIN{print "PERM-" 1 "-DONE"}'`
        : 工具条数 === 1
          ? `awk 'BEGIN{print "PERM-" 2 "-DONE"}'`
          : undefined
      if (命令 !== undefined) {
        message = {
          role: 'assistant',
          content: `先跑第 ${工具条数 + 1} 条`,
          tool_calls: [{ id: `p${工具条数 + 1}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 命令 }) } }],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '两条都跑完了。' }
      }
    }
    if (mode === 'tool-same-twice') {
      // 刀67b：「写进设置」那条规则的范围是**那条命令**（不是整个工具），所以判据要的是
      // **同一条命令**跑两次——第一次问、第二次不问。与上面的 `tool-twice`（两条不同命令）正好是
      // 一对对照：会话授予按**工具**记（换了命令也免问），持久规则按**命令前缀**记（换了命令照问）。
      // 输出那串字刻意拼出来（`"PERM-" "DONE"`）⇒ 命令文本里不含 `PERM-DONE`，屏上每出现一次
      // 就是真跑了一次（工具行的摘要撞不上它）。
      let 工具条数 = 0
      try { 工具条数 = JSON.parse(body).messages.filter((m) => m.role === 'tool').length } catch { 工具条数 = 0 }
      if (工具条数 < 2) {
        message = {
          role: 'assistant',
          content: `先跑第 ${工具条数 + 1} 条`,
          tool_calls: [{
            id: `s${工具条数 + 1}`,
            type: 'function',
            function: { name: 'bash', arguments: JSON.stringify({ command: `awk 'BEGIN{print "PERM-" "DONE"}'` }) },
          }],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '两条都跑完了。' }
      }
    }
    if (mode === 'tool-then-text') {
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          content: '先跑一条命令',
          // 输出里带**只在运行时才知道**的东西（`$$` = shell 的 pid）：判据才能把「命令真跑出来的
          // 那一行」与「工具行里那条命令摘要」分开 —— 前者长得像 `命令输出-12345-尾`，后者是
          // `$(echo 命令输出)-$$-尾`。分不开的话，负控会把「摘要里有这几个字」当成「回显过了」。
          tool_calls: [{ id: 'cmd1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'printf "%s\\n" "$(echo 命令输出)-$$-尾"' }) } }],
        }
        finish = 'tool_calls'
      }
    }
    if (mode === 'tool-background') {
      // issue #48：让模型用 **`run_in_background`** 起一条长命令 —— run 随后正常收尾，
      // 而那条命令还在跑。判据要量的就是「收尾之后进程还等不等它」（修前会一直等到它自然结束）。
      // `MOCK_LLM_BG_PID_FILE`：命令把自己的 pid 写进去（`$$` = 后台任务那层 shell 的 pid），
      // 判据据此确认「它真被终止」，而不是只看进程退没退（退出了也可能是留成了孤儿）。
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        const pidFile = process.env.MOCK_LLM_BG_PID_FILE
        const sleepS = process.env.MOCK_LLM_SLEEP_S ?? '60'
        const timeoutMs = process.env.MOCK_LLM_BG_TIMEOUT_MS
        const command = pidFile === undefined || pidFile === ''
          ? `sleep ${sleepS}`
          : `echo $$ > '${pidFile}'; exec sleep ${sleepS}`
        // `MOCK_LLM_BG_TIMEOUT_MS`：改走「前台跑、超时转后台」（`G2-18`）那条真机路径 ——
        // 那时工具**不是** `run_in_background`，而是给一个远小于命令时长的 timeout。
        // 转后台要求工具有 cwd（没有归属就不交给后台，退回杀树）⇒ 判据要给 `MOCK_LLM_BG_CWD`。
        const cwd = process.env.MOCK_LLM_BG_CWD
        const 归属 = cwd === undefined || cwd === '' ? {} : { cwd }
        const args = timeoutMs === undefined || timeoutMs === ''
          ? { command, run_in_background: true, ...归属 }
          : { command, timeoutMs: Number(timeoutMs), ...归属 }
        message = {
          role: 'assistant',
          content: '起个后台任务',
          tool_calls: [{ id: 'bg1', type: 'function', function: { name: 'bash', arguments: JSON.stringify(args) } }],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '后台任务已起，收尾。' }
      }
    }
    if (mode === 'tool-slow') {
      // 刀85：让一个工具**真的跑几秒**——状态栏的「⏱ bash 3.4s」得有东西可数。
      // `bash` 会走 Guardian 的确认条（与刀58 同一条路），e2e 里要先按 y 它才真跑。
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          content: '跑个慢命令',
          tool_calls: [{ id: 'slow1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `sleep ${process.env.MOCK_LLM_SLEEP_S ?? '4'}` }) } }],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '跑完了。' }
      }
    }
    if (mode === 'tool-huge') {
      // 刀87：一次 bash 输出 **60 行**——折叠时只有 4 行，`Ctrl+F` 展开后 60 行**高过一屏**
      // （34 行终端里消息区 28 行）。判「搜索期间渲染与命中用同一个坐标系」必须有这个高度差：
      // 内容不满一屏时，视口不管滚到哪儿都把全部行画出来，坐标系错位根本显不出来（第一版就是这么假绿的）。
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          content: '跑一条很长的输出',
          tool_calls: [{ id: 'huge1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: "printf 'BIG-%s\\n' $(seq 1 60)" }) } }],
        }
        finish = 'tool_calls'
      }
    }
    if (mode === 'tool-parallel') {
      // 刀89：一次回**两个** tool_calls（core 的工具当前全并行），且两条都真的跑几秒——
      // 状态栏「⏱ 2 个」要有一个够长的窗口才抓得住（第一条 3s、第二条 5s ⇒ 前 3 秒都在跑）。
      // 判的是「个数」这件事实，与两条各自跑多久无关；之所以还要它们真跑，是因为太快的话
      // 并行窗口只有几毫秒，`waitFor` 抓不到（刀84 踩过「抓不住某一瞬」）。
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          content: '并行跑两条',
          tool_calls: [
            { id: 'par1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'sleep 3' }) } },
            { id: 'par2', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'sleep 5' }) } },
          ],
        }
        finish = 'tool_calls'
      } else {
        message = { role: 'assistant', content: '两条都跑完了。' }
      }
    }
    if (mode === 'tool-big') {
      let 有工具结果 = false
      try { 有工具结果 = JSON.parse(body).messages.some((m) => m.role === 'tool') } catch { 有工具结果 = false }
      if (!有工具结果) {
        message = {
          role: 'assistant',
          // 这一句是**工具调用前**先说的那半句（真流式里它先到、工具调用随后到）。文本故意与用户那句不同：
          // 两边一样的话，「它自成一个助手条目」和「它与用户那句是同一串字」就分不开了（刀18 的回归判据要分）。
          content: '先跑一条长输出看看',
          // 命令本身**不含** `LINE-` 字样（只有 `seq` 与 `%s`），输出里的 `LINE-<n>` 只可能来自真跑：
          // 这条判据才分得清「屏幕上出现了第 12 行」与「工具行摘要里就有这几个字」。
          tool_calls: [{ id: 'big1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: "printf 'LINE-%s\\n' $(seq 1 12)" }) } }],
        }
        finish = 'tool_calls'
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    // `slow`（刀20）：**只拖第一个请求**——一个回合里不止一次 LLM 调用（正文那条之后还有记忆提取
    // 之类的尾巴），每个都拖就成了「回合 = 2×delay」，判据要的是「这一轮够久」而不是「拖两次」。
    // 不写在上面的分支里：那些分支会提前 `return` 自己写响应；这里只对「落到默认文本」的那条路生效。
    const delay = mode === 'slow' && !已拖过 ? Number(process.env.MOCK_LLM_DELAY_MS ?? '0') : 0
    已拖过 = true
    const usage = usageFor(body)
    if (Number.isFinite(delay) && delay > 0) { setTimeout(() => res.end(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage })), delay); return }
    res.end(JSON.stringify({ choices: [{ message, finish_reason: finish }], usage }))
  })
})

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address()
  process.stdout.write(`mock-llm ready http://127.0.0.1:${port}/v1\n`)
})
