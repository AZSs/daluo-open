// 一次性探针：逐个闸真跑，量各自耗时（决定要不要削夹具）。
import { 闸们 } from '../../scripts/gate-registry.ts'
import { 跑一条 } from '../../scripts/check-gates.ts'

const 起 = Date.now()
for (const 记 of 闸们) {
  const t0 = Date.now()
  const 红 = await 跑一条(记, true)
  const t1 = Date.now()
  const 绿 = await 跑一条(记, false)
  const t2 = Date.now()
  console.log(
    `${记.脚本.padEnd(42)} 违规 ${String(t1 - t0).padStart(6)}ms  合法 ${String(t2 - t1).padStart(6)}ms  ` +
      `红=${红.length === 0 ? 'OK' : JSON.stringify(红)}  绿=${绿.length === 0 ? 'OK' : JSON.stringify(绿)}`,
  )
}
console.log(`合计 ${Date.now() - 起}ms`)
