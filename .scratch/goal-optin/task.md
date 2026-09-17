# 任务书：目标模式的开关是否真的只在开了以后才有「目标」这一步

在当前目录下按顺序做完：

1. 用 write_file 创建 `notes.txt`，内容就是一行：`hello daluo`
2. 用 write_file 创建 `check.mjs`：读 `notes.txt`，若内容含 `hello daluo` 就打印 `OK`，否则打印 `BAD` 并 `process.exit(1)`
3. 用 bash 跑 `node check.mjs`，确认输出是 `OK`
4. 关于「目标」：**如果你的工具列表里有 `goal` 工具**，就用它把本次目标记下来（goal create，objective 一句话），
   做完后用 goal update 把状态标成 `completed`；**如果没有 `goal` 工具**，不要尝试调用它，
   直接在最终回复的最后一行原样写出这句话：`本次环境没有 goal 工具`。

收尾时用一段话汇报：产出了哪些文件、`node check.mjs` 的输出、以及第 4 步的结论。
