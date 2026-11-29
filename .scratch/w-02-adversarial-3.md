# W-02 ③（barrier 口径 / 回显确定性）对抗审查记录

- 日期：2026-11-29；审查者：claude-code `adv-batch3`；执行受限（dontAsk），静态推演。
- 结论：**裁定站得住**（barrier 是当前设计的正解）；两处表述要收口；**回显必须改**。

## 阻塞（2 条，均已修）
- **B1**：③ 声称完成但 `renderResults` 排序没落（`tool/result` 正文行序随完成时序抖，与
  `workflow/end` 已排序矛盾）⇒ 已改按 **id 码点序**（`compareNodeIds`），回显/end/复现摘要/注册表列表同源；
  判据 2 条（插入序相反 ⇒ 逐字相同；大小写/中文混排走码点序）。
- **B2**：`spec/workflow-history.md:143-145` 仍写「实现 = 滑动窗口」⇒ 已加 2026-11-29 更正。

## 非阻塞（9 条）
- N1 `maxConcurrency = NaN` 静默全 skip ⇒ 已修：非整数/`<1` fail loud；判据 1 条。
- N2 三处 `localeCompare` 跨 locale 不稳 ⇒ 已修：统一 `compareNodeIds`（码点序）。
- N3 barrier 判据依赖缺省并发 ⇒ 已修：显式 `{ maxConcurrency: 2 }`。
- N4 30ms 探测窗口：慢机不会假失败，极端过载可能漏抓突变；接受。
- N5 平铺 DAG（无依赖）波间门一次都不评估 ⇒ 已在 ③ spec 的「已知边界」写明（`verify` 由 node 级复现门覆盖）。
- N6 fatal 会留 `workflow/start` 无 `workflow/end` ⇒ 已在 ③ spec 与 G5-42 旁写明（工具出口转 error，不补 end）。
- N7 空 nodes 直调 `runWorkflow` 返回 `{}` ⇒ 已修：`validateWorkflow` 拒空；判据 1 条。
- N8 全部 skip/ready 被 skip 无假过 ⇒ 确认无 bug。
- N9 同批内依赖不可能存在、`ctx.upstream` 总看到更早已完成上游 ⇒ 确认；顺手更正一处旧注释。
