/**
 * 记忆存储的恢复入口（原 `core/src/session/project-paths.ts` 的 `restoreMemoryStores`，
 * 2026-11-05 随 memory 引擎拆出 core——内核边界收敛第 5 刀）。
 *
 * **为什么跟引擎走**：它构造的是引擎对象（MemoryStores = 两个 MemoryLog + 授权闭包）。
 * 路径约定（projectMemoryFile / globalMemoryFile）与授权账本读取（readAuthorizationFile）
 * 仍是内核件——env-passthrough 也读那份账本；这里从 `@daluo/core/internal` 拿。
 *
 * **授权**（G4-04 后半，spec/a4-memory.md）：装配时把用户设置里的授权账本读出来包成
 * `MemoryStores.authorization` 注给工具与自动提取——记忆是**可授权对象**，撤销后三工具
 * 一律拒。**生效时机**：装配时读一次 ⇒ 撤销在**下一次运行**生效（拒绝原因里写明了这一点）。
 */
import { globalMemoryFile, globalSettingsFile, projectMemoryFile, readAuthorizationFile } from '@daluo/core/internal'

import { memoryAccessFrom } from './authorization.ts'
import { MemoryLog } from './memory.ts'
import { createOllamaEmbedder } from './ollama-embedder.ts'
import { createSemanticRecall } from './semantic-recall.ts'
import type { SemanticRecallLayer } from './semantic-recall.ts'
import type { MemoryStores } from './tools.ts'

/**
 * 语义召回层（第 3 刀）：**缺省关**，`DALUO_SEMANTIC_RECALL=1` 才开。
 *
 * 为什么缺省关：它要去连本机 ollama（模型名/端口/在不在都不归产品管），缺省开会让每个
 * 没装 ollama 的用户每轮多付一次连接失败——哪怕有冷却，也仍是把「默认体验」赌在外部进程上。
 * 开了之后不可用也只是**静默降级回词法**（`rank()` 返回 undefined），不是故障。
 *
 * **project 与 global 各一份**：索引按 key 存，两个库的 key 空间独立（同名不同库很常见），共用一层
 * 会互相覆盖向量。
 */
function 语义召回层(): SemanticRecallLayer | undefined {
  if (process.env.DALUO_SEMANTIC_RECALL !== '1') return undefined
  return createSemanticRecall({ embed: createOllamaEmbedder() })
}

export async function restoreMemoryStores(cwd: string): Promise<MemoryStores> {
  const 读 = readAuthorizationFile(globalSettingsFile())
  const 授权源 = 读.kind === 'ok' ? { authorizations: 读.authorizations, memoryGrants: 读.memoryGrants } : {}
  const projects = await MemoryLog.restore(projectMemoryFile(cwd))
  const global = await MemoryLog.restore(globalMemoryFile())
  // 语义召回在这里挂：`MemoryStores.projects/global` 是 5 处 autoRecall 装配点拿到的同一个对象，
  // 所以装配点一行都不用改（它们只认 `store.recallRanked` 这个形状）。
  projects.attachSemanticRecall(语义召回层())
  global.attachSemanticRecall(语义召回层())
  return {
    projects,
    global,
    authorization: (scope) => {
      // **fail-closed**（2026-09-22 自审中项）：设置文件**存在但读不出来**（坏 JSON/权限）时**拒**——
      // 若按「读不到＝缺省授权」放行，一次「设置被写坏/复位」就把已撤销的项目悄悄放回来
      // （而这种事当天刚真实发生过一次）。文件**不存在**才是「没设过」＝缺省授权。
      if (读.kind === 'unreadable') {
        const 谁 = scope === 'global' ? '全局记忆' : `项目 ${cwd} 的记忆`
        return {
          allowed: false,
          reason: `已拒绝：无法确认${谁}的授权状态（用户设置文件读不出来：${读.file}）——fail-closed；修好或删掉该文件即可恢复。`,
        }
      }
      return memoryAccessFrom(授权源, scope === 'global' ? { scope: 'global' } : { scope: 'project', project: cwd })
    },
  }
}
