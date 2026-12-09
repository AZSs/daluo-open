# 0030 — 并发插件开关静默丢更新

> 冻结于 2026-12-08。GitHub #148 报告两个不同用户插件并发 `POST /plugins/toggle` 都返回 200，但最终
> `plugins.disabled` 只剩后一个。体例见 `spec/postmortem.md`。

## Executive summary

旧实现把 `plugins.disabled` 的读、改、写拆成三步：锁外 `停用列表(file)` 读快照，本地 Set 修改，再
`saveSettings` 覆盖整份设置。两个并发请求读到同一旧数组，后写者抹掉前写者。生产代码已在统一并发收口
`3620047d` 中改成 `updateSettings(file, 当前 => ...)`，但一直缺少直接覆盖该场景的回归判据。本次补上真 HTTP
并发测试，并把响应数组改为从已提交设置重读。

## Impact

- 影响面：插件管理页的启停；两个管理员/两个标签页同时操作时，先停用的插件会重新被装配。
- 严重度：中高。界面两次都显示成功，实际状态少一项，属于静默数据丢失和错误即时生效。
- 未波及：单请求启停、内置/注册表 403、reload 后下一次装配；既有判据保持绿。

## Timeline

- 2026-12-07：GitHub #148 报告并发 toggle 后 disabled 只余后一个 ID。 [证据: file packages/server/test/plugins.test.ts:249]
- 2026-12-08：`3620047d` 把生产写点统一改成 `updateSettings(file, 当前 => ...)`，读改写整段持锁。 [证据: file packages/server/src/plugin-management.ts:246]
- 同日：补真 HTTP 并发回归；两请求均 200，落盘与页面均保留两者。 [证据: file packages/server/test/plugins.test.ts:249]
- 同日：响应 `disabled` 改为从 `updateSettings` 返回的已提交设置重读；变异回锁外读改写稳定红。 [证据: file packages/server/src/plugin-management.ts:252]

## Root cause

**共因：把“文件原子写”误当成“读改写原子”。** 原子替换只保证文件不半截，不保证两个写者基于同一旧快照
时后写保留前写的键。`plugins.disabled` 是一个集合型设置，却按“本地 Set + 覆盖整份设置”实现，锁必须覆盖
读和写两端。正确形态是 `updateSettings` 的受锁 mutator：在锁内读最新设置、修改、返回新对象，再原子写。

为什么此前没抓到：既有插件判据都是串行 toggle，没有两个不同 ID 的并发请求；单请求逻辑完全正确。

## Guardrails added

- 生产：`plugins.disabled` 读改写整段在 `updateSettings(file, mutator)` 内；响应从返回的已提交设置重读。
- 判据：两个不同用户插件并发停用 ⇒ 两个响应 200、响应 disabled union 含两者、settings 落盘含两者、
  GET /plugins 两张卡都 disabled。
- 变异验证：退回“锁外读 → 延迟 → saveSettings 覆盖”后，该判据稳定红在 `Set{'two'} ≠ {'one','two'}`。
- TODO `U-53` 与本文留档。

## Lessons

1. **原子写 ≠ 原子读改写**：集合/列表型设置必须在同一把锁里读和写。
2. **并发判据要用不同键**：同一键并发只是串行语义；不同键并发才能证明没有整表覆盖。
3. **响应要来自提交后的状态**：不要依赖 mutator 副作用变量，读回已提交设置更接近“服务端真实状态”。
4. **回归测试要配变异红证**：条件竞争测试若从不红，无法证明它在守什么。
