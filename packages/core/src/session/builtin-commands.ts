/**
 * 内置斜杠命令集（spec/commands.md 决策 3）——**CLI 与 Web 共用一个装配入口**。
 *
 * **为什么从 CLI 搬进 core**（2026-09-17）：这份集合原来只注册在 `packages/cli/src/chat.ts`
 * （当时的口径是「内置集是产品决策，注册在装配处」）。Web 面接上命令注册表之后，**两个入口各写一份
 * 必漂移**（本仓同族教训：lifecycle 校验散在入口会漂移）——而这两个入口的差别只在**谁来调用**
 * （CLI 的 readline / 页面的 composer），命令本身一模一样。故收成一处：
 * `createBuiltinCommandRegistry()`，CLI 与 server 都调它。
 *
 * 四条命令全部**复用既有宿主能力、零新真相**：`/help` 经 `ctx.registry` 自省；
 * `/title` `/archive` `/unarchive` 走 `lifecycle.ts` 的 core 助手（校验单一来源在 core，
 * 两个入口都是薄壳）。
 */
import { CommandRegistry } from './commands.ts'
import { renameSession, setArchived } from './lifecycle.ts'

/** 四个内置命令的注册表（每次调用给一份新的——注册表是有状态的，别共享实例）。 */
export function createBuiltinCommandRegistry(): CommandRegistry {
  const registry = new CommandRegistry()
  registry.register({
    name: 'help',
    description: '列出可用命令',
    handler: async (ctx) => ctx.registry.list().map((c) => `/${c.name} — ${c.description}`).join('\n'),
  })
  registry.register({
    name: 'title',
    description: '修改当前会话标题（/title 新名）',
    handler: async (ctx) => {
      await renameSession(ctx.log, ctx.args) // 空 title 是用户错误，core fail loud → done kind:error
      return `已改名：${ctx.args}`
    },
  })
  registry.register({
    name: 'archive',
    description: '归档当前会话',
    handler: async (ctx) => {
      await setArchived(ctx.log, true)
      return '已归档（daluo ls 不再默认列出）'
    },
  })
  registry.register({
    name: 'unarchive',
    description: '取消归档当前会话',
    handler: async (ctx) => {
      await setArchived(ctx.log, false)
      return '已取消归档'
    },
  })
  return registry
}
