# chat-continue.md 的演进记录（2026-11 从 `spec/chat-continue.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进（B2 流式渲染基础，commit 见 TODO）


- request step 支持流式路径：`ctx.useStream` → completeStream 逐块聚合 + `onAssistantText` 实时外发 assistant 文本增量；
  返回同形 LlmResponse（含 tool_calls 聚合），事件落盘与非流式一致（测试证明无碎片）。
- runner RunInput.stream / onAssistantText；chatLoop stream/writeDelta；`daluo chat --stream` 开启流式实时打印。
- 范围说明：这是「流式渲染真实工作（消费 completeStream）」的基础闭环；完整 TUI 交互面板（布局/历史回卷/滚动）**②排低**（产品换壳）。

> **续跑的会话寻址**：裸文件名先补 `<cwd>/.daluo/sessions/`；**跨 worktree / 跨项目**的扩展见
> `spec/workspace-worktree.md` 的「演进：跨 worktree 的会话寻址」（`G3-20`，实现落 `packages/cli/src/resume.ts`）。
