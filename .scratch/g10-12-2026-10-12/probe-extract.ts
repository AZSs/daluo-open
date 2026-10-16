// 探针：证明 code-graph 的 extractFile 对**注释里的 @daluo/* 免疫**（编译器把注释当 trivia）。
// 靶子：packages/core/src/index.ts 第 2 行注释里就写着 `@daluo/core`（若会假报自环，这里立刻现形）。
import { readFileSync } from 'node:fs'
import { extractFile } from '../../scripts/code-graph.ts'

const root = '/Users/zhangzhi/Documents/myproject/daluo'
for (const f of [
  'packages/core/src/index.ts',
  'packages/core/src/internal.ts',
  'packages/cli/src/chat.ts',
  'packages/cli/src/serve.ts',
]) {
  const p = extractFile(f, readFileSync(`${root}/${f}`, 'utf8'))
  const 包级 = [...new Set(p.imports.map((i) => i.spec).filter((s) => s.startsWith('@daluo/')))]
  console.log(`${f}\n  imports=${p.imports.length}  包级说明符=${JSON.stringify(包级)}`)
}
