import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * run 的参数面（spec/b1-cli.md flag 语义）：`--resume` 缺值必须 fail loud exit 42。
 * 此前降级成 flag 后无人校验（args.ts 注释说「调用方校验」但 run.ts 没做）——
 * `daluo run "问" --resume` 会静默开新会话，丢了 resume 意图。
 *
 * run.ts 顶层即 `main()`（import 即执行副作用），无法直接单测——
 * 沿用 entry-wiring.test.ts 的源码接线断言：行为本体（missingValues/missingValueError）在 args.test.ts。
 */

const cliSrc = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

describe('run：--resume 缺值 fail loud（接线）', () => {
  const src = readFileSync(join(cliSrc, 'run.ts'), 'utf8')

  it('★ --resume 缺值 → 报错 + exit 42，且在装配会话之前（不静默开新会话）', () => {
    expect(src).toContain("missingValueError(parsed, 'resume')")
    // 报错文案本体在 missingValueError（args.test.ts 钉住），这里钉「真的打印给用户 + 退出码 42」
    expect(src).toMatch(/console\.error\(`daluo run: \$\{resumeMissing\}`\)/)
    // 校验必须发生在 setupSession 之前——否则会话已装配，「静默开新会话」事实上已发生
    expect(src.indexOf("missingValueError(parsed, 'resume')")).toBeLessThan(src.indexOf('setupSession('))
    expect(src).toMatch(/process\.exit\(EXIT\.input\)/)
  })
})
