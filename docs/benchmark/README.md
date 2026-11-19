# 基准结果归档（仓内可核查的成绩单）

> 这份目录回答一个问题：**「你们跑过什么、跑在哪个模型上、试了几次、超时口径是什么、逐题结果如何」**
> ——并且**任何人可以按这里写的命令复算**。它不是排行榜，也不冒充官方成绩：**自测 ≠ 官方榜**。

## 格式（`daluo-benchmark-v1`）

`results/*.json` 的每一份都必须是下面这个形状（由 `scripts/check-benchmark.ts` 强制）：

| 字段 | 含义 | 缺了会怎样 |
|---|---|---|
| `format` | 固定 `"daluo-benchmark-v1"`（读侧拒收陌生结构） | 闸红 |
| `suite` | 哪套用例集（如 `core` / `real`） | 闸红 |
| `model` | 跑在哪个模型上；**脚本模式必须写 `scripted`**（假模型不许冒充真模型） | 闸红 |
| `trials` | 每题试次（≥1） | 闸红 |
| `timeoutMs` | **超时口径**（毫秒；0 = 未设超时，也要显式写） | 闸红 |
| `generatedAt` | 生成时间（ISO，可解析） | 闸红 |
| `results[]` | 逐题 `{ case, ok, score, durationMs? }`；`score` 本题过=1、不过=0（**不编部分分**） | 闸红 |

**为什么口径字段是硬要求**：一份只有分数的成绩单没法被复算——「没过」可能是模型不行、也可能是
超时被杀；「跑过一次」也可能其实是重试了五次里最好的一次。缺了模型/试次/超时，这份文件对第三方
**没有证明力**。两套超时口径不可混用（`spec/eval-harness.md` 的既有纪律）。

## 怎么产生 / 复现

```bash
# 离线脚本模式（假模型，可复现；仓内现有归档就是这么来的）
npm run eval:archive

# 真模型（需要 DALUO_LLM_BASE_URL / _API_KEY / _MODEL；工程命令跑在合成 HOME 里，不碰用户配置）
node scripts/run-evals.ts --suite eval/suites/real --real --model <模型名> \
  --archive docs/benchmark/results/real-<模型名>-<日期>.json --trials 1 --timeout-ms 120000
```

`--archive` 拒绝在真模式下产出**不带模型名**的归档（没有模型的成绩单没有意义）。

## 现有归档

| 文件 | 内容 | 说明 |
|---|---|---|
| `results/core-scripted.json` | 内置 core 用例集 3 题全过 | **脚本模式基线**（假模型），证明评测管线与归档口径自洽；不代表任何模型能力 |

## 校验

`npm run check` 里的 `check:benchmark` 会逐个检查 `results/*.json` 的口径字段；**缺口径即红**
（且至少要有 1 份归档——空集的通过不是检查通过）。新增归档请同 commit 更新本表。
