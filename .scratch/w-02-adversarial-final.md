# W-02 最终提交复审记录（adv-final）

- 日期：2026-11-29；被审提交：`33493ed7`（worktree `/tmp/daluo-adv-final`）
- 审查者：claude-code `adv-final`；执行受限（dontAsk），静态取证 + 推演。
- 结论：**暂不无条件签收**——原 6 项与折叠发现代码全部落地、判据多为真钉，但新引入一条可达的
  **静默丢事件**路径（P1）。修掉 P1 + 补 N6 判据后可签收。

## P1（已修）：stale 残行修复会删掉并发写入的完整事件

- 链路：`loadEventLinesRepairing` → `repairTornTailRecorded(file, {line})` → `repairTornTail`。
  registry 两处 `appendEventLine` **不带尾换行**；`残行起始(buf, line)` 对「该行现在是合法 JSON」返回
  `undefined`，旧实现 fallback `lastIndexOf('\n')+1` = 那条合法事件的起点 ⇒ truncate 删掉它，
  且 `recordRepair` 把数据丢失记成「修复」。
- 修法：①`repairTornTail` 给了行号时**只按行号截**，`残行起始 === undefined` 直接返回（不 fallback）；
  ②registry 两处 append 补 `+ '\n'`（与 memory/workspace 同纪律）。
- 判据：`torn-tail.test.ts` 2 条（stale 行号 ⇒ 文件逐字节不变；真残行 ⇒ 仍按行号截断）。

## 非阻塞（14 条中的其余，处置）

- **记忆日志同类 B1**：`memory.ts` 两处读改走 `loadEventLinesRepairing` + 并发测试 1 条（已修）。
- **N6 UUID 无判据**：sessionId 测试加全 UUID 正则（已修）。
- **命名确定性挡不住 Date.now**：改 golden digest（测试内独立算 sha256(utf16le)）（已修）。
- **空 logFile 测试在旧提交也绿**：改用 `undefined as never`，断言理由含 `.jsonl` 且无 TypeError（已修）。
- **parseSpec 无工具级判据**：补 `__proto__` 依赖键经 `tool.run` 的判据（已修）。
- **`renderDefinitions` 未排序**：按名字码点序（与 SDK list 同口径）（已修）。
- **spec 文案/「唯一调用点」过强**：按代码回写；改成「dispatch 执行面唯一入口，直跑有意直调」（已修）。
- **`.repairs` 与 repair-observability 口径冲突**：spec 补 2026-11-29 更新（已修）。
- **memory/workspace 修复后 `已知字节` 偏大**：修复后重 stat（已修）。
- **30ms 空窗 / 多进程在途写 / 校验和等**：接受为已知边界（低概率假阴性/理论竞态）。
