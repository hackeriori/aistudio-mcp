# AI Studio 页面探索清单

> **2026-12-24 实测更新**：M2 页面探索与端到端验证已完成，结论已写回 `selectors.ts` /
> `page-model.ts` / `session.ts`，下方各步勾选已按真实页面更新。实测细节见文末「实测结论」。
> 探索 CLI 现已支持 `clicktext`、`uploadtext`、`sleep`、`state --verbose`、`batch`（带引号参数）。

按顺序一步步来，每一步都用 `npm run explore -- ...` 观察真实页面，把结论写回
`src/aistudio/selectors.ts` / `page-model.ts`，并在这里记录快照要点与日期。

前提：Chrome 正在运行，且在 `chrome://inspect/#remote-debugging` 里允许了远程调试（默认 `auto` 模式，
直接复用日常 Chrome）。如果想用独立的专用 Chrome，可 `npm run start-chrome` 后设
`AISTUDIO_CDP_URL=http://127.0.0.1:9333`（`cdp` 模式）；或用 `AISTUDIO_CONNECT_MODE=managed` 让桥自己
启动带 `.chrome-profile` 的 Chrome 窗口。

注意：`npm run explore` 每次都是新的 chrome-devtools-mcp 子进程，`pageId` 会重新编号；
探索时以当次 `pages` 的输出为准。

---

## 第 0 步：跑通连接（复用日常 Chrome）

```powershell
npm run explore -- pages
npm run explore -- open
npm run explore -- pages
```

记录：
- [ ] 首次 `pages` 是否成功连上日常 Chrome？耗时多少（autoConnect 首次约 10–15 秒）？
      连不上时错误是否为 `Could not connect to Chrome... chrome://inspect/#remote-debugging`？
- [ ] `pages` 输出里能看到你自己的标签页 + 新开的 AI Studio 标签页吗？`explore -- open` 是否在前台新开标签？
- [ ] `pages` 标签行格式：`<id>: <title> (<url>) [selected]` 实际是什么样？
      `parsePages` / `isAiStudioPage` 是否匹配（关键：行内容是否包含 `aistudio.google.com` 或 `Google AI Studio`）？
- [ ] 新开标签的 id 与 `[selected]` 标记是否符合预期；关掉一个标签后其他标签 id 是否保持不变。
- [ ] 在 MCP server 里（`ask_expert`）验证：首次调用是否在**后台**新开一个 AI Studio 标签页（不切走你当前标签页、
      不抢焦点）；你自己事先开着的 AI Studio 标签页是否**没有**被选中/改动；第二次调用是否复用同一个自动化标签页。
- [ ] **后台标签页操作（关键）**：保持你在另一个标签页上工作，`ask_expert` / `explore` 只带 `pageId` 对后台的
      自动化标签页做 `take_snapshot` / `click` / `type_text` / `press_key` / 轮询，是否全部正常？
      你当前正在看的标签页和窗口焦点是否始终没被切走？

## 第 1 步：登录状态

```powershell
npm run explore -- state <pageId>
npm run explore -- snap <pageId> --quiet   # 存档，然后打开 .debug/explore/*.snapshot.txt 细看
```

未登录时：
- [ ] 最终 URL 是什么？（`accounts.google.com/...` 还是 aistudio 页面内嵌登录按钮？）
- [ ] 登录按钮/链接的 role 和 name 原文是什么？更新 `AISTUDIO.loginButtonNames`。
- [ ] 登录后是否会被重定向回 `aistudio.google.com`？等待多久？

登录后：
- [ ] `state` 输出的 `state=` 是 `ready` 吗？若不是，是 `findComposer` 没找到，还是被误判为 `login_required`？
- [ ] 记下无需登录时页面上是否还存在任何 "Sign in" 字样的按钮（避免误判）。

## 第 2 步：主界面结构（新对话页）

```powershell
npm run explore -- open https://aistudio.google.com/
npm run explore -- state <pageId>
```

- [ ] 输入框的 role（`textbox`? `combobox`? 其他?）和 name 原文；是否 `focused`。
- [ ] 页面上有几个 textbox/combobox，`findComposer` 选中的是否就是底部输入框。
- [ ] 空输入框时 Send 按钮：是否存在？是否 `disabled`？name 原文？
- [ ] "New chat" 按钮/链接是否存在？role 和 name；点击后页面变化。
- [ ] 模型选择器显示在哪里（按钮/combobox 的 name 含什么，如 "Gemini 2.5 Pro"）？记录其 uid 的定位特征，为以后指定模型做准备。
- [ ] 顶部的提示词模板/示例卡片是否会干扰答案提取（它们的文本节点位置）。
- [ ] 根节点 `RootWebArea` 的 `url` 是否是当前页面地址？标题是什么？

把确认后的输入框/按钮规则更新到 `src/aistudio/selectors.ts` 对应字段，并删除猜测项。

## 第 3 步：输入与发送（整段一次写入）

```powershell
npm run explore -- click <pageId> <composerUid>
npm run explore -- type <pageId> "hello"
npm run explore -- state <pageId>          # 看 Send 是否出现/可用、输入框 value
npm run explore -- snap <pageId> --quiet   # 对比写入前后
```

- [ ] **后台标签页里点击/写入（关键）**：你切到别的标签页（让自动化标签页处于后台）时，`click` 输入框 + 一次
      `type_text` 整段写入是否仍能进入输入框、快照里 `value`/文本节点是否更新？（验证 chrome-devtools-mcp 的
      焦点模拟对 AI Studio 生效，且不会把你的当前标签页切走。）
- [ ] `click` 输入框后，一次 `type_text` 整段写入是否能正常进入输入框？快照里 `value`/文本节点是否更新？
- [ ] 输入普通文本后，Send 按钮的 name 和 disabled 状态。
- [ ] **多行文本（关键）**：`type_text` 一次写入含 `\n` 的多行文本（模拟粘贴整个提问模板）时，
      是原样换行？还是被拆成多次回车导致提前发送/只发出第一行？用一段带空行和多段的中文测试：
      ```powershell
      npm run explore -- type <pageId> "第一行`n`n第三行：QUESTION"
      npm run explore -- state <pageId>
      ```
      - 若换行正常：`prompts.ts` 的多行模板保持不变。
      - 若 `\n` 触发了发送或丢行：记录实际行为，改为单行模板（空格/分隔符拼接）或改用其他一次写入方式，
        并更新 `buildExpertPrompt`。
- [ ] `Enter` 是发送还是换行？`Shift+Enter` 的行为？（发送判定里以 Send 按钮为主、Enter 为兜底，要确认兜底安全。）
- [ ] 中文/emoji/Markdown 符号（`#`, `*`, 反引号）整段写入后是否原样保留；长文本（几千字）是否完整。
- [ ] 点击 Send 后：输入框是否清空？页面是否出现停止按钮？记录从点击到出现停止按钮的延迟。

## 第 4 步：生成中与完成信号

发送一个需要几秒回答的问题（例如"用三句话解释量子隧穿"），在生成过程中反复 `snap`/`state`：

```powershell
npm run explore -- click <pageId> <sendUid>
npm run explore -- state <pageId>     # 立刻
npm run explore -- state <pageId>     # 2 秒后
npm run explore -- state <pageId>     # 完成后再看
```

- [ ] **后台生成（关键）**：自动化标签页不在前台（你在看别的标签页）时发送，AI Studio 是否正常开始生成、
      流式输出并在完成时出现操作按钮？若后台被节流导致不输出，记录现象并评估保底策略。
- [ ] 生成中：`Stop` 按钮的 role/name 原文（更新 `AISTUDIO.stopButtonNames`）；是否存在其他"生成中"标志。
- [ ] 用户消息（你的 prompt）在快照里长什么样：文本被拆成几个节点？是否原样回显？
- [ ] 助手回答在快照里的结构：`StaticText`/`paragraph`/`heading`/`code`/`list` 各自的层级与 name；
      流式输出时文本如何追加；代码块里是什么节点；列表、加粗、链接是否保留。
- [ ] 完成后：Stop 按钮消失？出现哪些操作按钮（Copy/Regenerate/赞踩/更多）可作为"完成信号"？
      记下它们的 name（更新 `AISTUDIO.answerCompleteButtonNames`，并考虑用它替代/补充"按钮消失"判定）。
- [ ] 回答文本节点与页面其它文本（模型名、免责声明、模板卡片、输入框 placeholder）如何区分？
- [ ] 每次 `snap` 的 uid 编号会变化（`snapshotId_counter`），不要跨快照缓存 uid。

## 第 5 步：答案提取

用第 4 步保存的快照（`.debug/explore/*.snapshot.txt`）对照真实页面文字：

- [ ] 当前 `extractAnswer`（找到回显 prompt 之后的文本节点）产出的文本：
  是否完整？是否混入 UI 文案？代码块/列表格式是否可读？
- [ ] 根据真实结构重写 `extractAnswer`（例如：定位 `main`/对话列表容器子树的 depth 区间、
      只取助手轮次节点、按 `paragraph`/`code`/`listitem` 拼行、跳过按钮）。
- [ ] 生成中的部分答案与最终答案的差异；确认 `settleMs` 是否足够。
- [ ] 如果本地模型需要保留代码缩进，评估 a11y 文本是否足够；否则考虑用 `take_screenshot` 仅作人工调试。

## 第 6 步：新对话与清理

- [ ] 点击 "New chat" 后的 URL、页面状态、是否立刻 `ready`、是否可能弹出确认框。
- [ ] 若当前就在新对话页，点击 New chat 的表现（无变化？按钮不可用？）。
- [ ] 直接 `navigate_page` 到 `AISTUDIO_URL` 是否等价且更可靠？
- [ ] 连续两次 `ask_expert`：第二次是否在干净对话里（没有上一轮残留），确认 `freshChatPerAsk` 行为。

## 第 7 步：异常与边界

- [ ] 断网/请求失败时页面显示什么（toast、红字、重试按钮）？如何归类错误（可考虑新增 `PAGE_ERROR` 码）。
- [ ] 触达配额/限流时页面的提示文案与结构。
- [ ] 生成中关闭标签页 / Chrome 重启后 `list_pages` 的 id 变化（`BRIDGE_ERROR` 或自动重开）。
- [ ] 弹窗/对话框（如"丢弃草稿？"）出现时 `take_snapshot` 是否会阻塞；需要时用 `handle_dialog`。
- [ ] 登录过期时（删除 profile 或退出登录）`login_required` 判定是否仍成立。
- [ ] 很长的答案（> 20000 字）截断表现；代码块中大量文本是否出现在 a11y 树里。

## 第 8 步：节奏检查

- [ ] 打开 `AISTUDIO_LOG_LEVEL=debug` 跑一次完整 `ask_expert`，看每次操作（点击输入框、整段写入、点击 Send、
      点击 New chat 等）之间的随机延迟是否符合 `AISTUDIO_ACTION_DELAY_*`。
- [ ] 确认提示词是一次 `type_text` 整段写入（日志为 `writing prompt into the AI Studio composer (single write)`），
      不再有分段/逐行输入。
- [ ] 整个流程从点击发送到读回答案的耗时；自动化标签页在后台时，全程你的当前标签页/焦点是否未被切走，
      你手动切到自动化标签页能否看清提问与回答过程。

## 完成标准（M2）

- [x] `npm run explore -- state <pageId>` 在登录的就绪页面输出 `state=ready`，`composer`/`send` 均能定位；
- [x] 通过 MCP host 调用 `ask_expert` 能拿到完整、干净、无 UI 噪声的中文答案（欧拉回路算法题 46s，3139 字）；
- [x] 第二次调用在同一登录态下开新对话并成功（图片附件、音频+系统提示词均实测通过）；
- [x] 超时、未登录、无响应三类错误各自返回清晰的 code/hint，并在 `.debug/` 留下可用快照。

---

## 2026-12-24 实测结论（真实快照）

所有结论来自 `.debug/explore/*.snapshot.txt` 与 `.debug/explore/*.png`，角色/名称原文如下：

| 能力 | 真实 a11y 节点 | 实现位置 |
| --- | --- | --- |
| 输入框 | `textbox "Enter a prompt" multiline` | `selectors.ts` / `findComposer` |
| 发送按钮 | `button "Run Ctrl" description="Send prompt (Ctrl + Enter) Append to prompt (Alt + Enter)"`（空时 `[disabled]`） | `findSendButton` |
| 停止按钮 | `button "Stop" description="Cancel generation"` | `findStopButton` / `classifyPage` |
| 新对话 | `button "New chat" description="Already in a new chat" disableable disabled`（新对话页禁用，回退导航到 `AISTUDIO_URL`） | `startFreshChat` |
| 更多操作 | `button "查看更多操作" expandable haspopup="menu"` → `menuitem "Temporary chat"` | `ensureTemporaryChat` |
| 临时聊天已开启 | 静态文本 `" Your conversation won’t be saved automatically"` + `"Your conversations won't be saved. However, any files you upload will be saved to your Google Drive..."`（弯引号注意） | `isTemporaryChatOn` |
| 附件入口 | `button "Insert images、videos、audio或files" expandable haspopup="menu"` → `menuitem "Upload files"` / `"Drive"` / `"Record Audio"` / `"Camera"` / `"YouTube Video"` / `"Sample Media"` | `uploadAttachments` |
| 上传完成 | 附件卡片 `button "Remove media"` + `image "测试1.png"`；处理中 Send 按钮带 `description="Media is processing..."` 且 disabled；处理完成后消失 | `hasAttachmentChip` / `isMediaProcessing` |
| 运行设置 | `button "Reset default settings"`（清空当前系统提示词但不删预置项）、`button "高级设置"`（展开后可见 `combobox "Media resolution"`）、`combobox "Media resolution" value="Default"`、`option "High"` | `resetRunSettings` / `setMediaResolutionHigh` |
| 系统提示词 | `button "System instructions"` → 面板 `button "关闭面板"` + `combobox "双语字幕制作" value="双语字幕制作"` → verbose 快照中 `option "双语字幕制作"` / `option " Create new instruction"`（无 None 选项，用 Reset default settings 清除） | `applySystemPrompt` |
| 完成信号 | `toolbar "Response actions"` 或 `button "Good response"` / `"Bad response"` / `"复制"`（须在当前轮次 `heading "Model"` 或 `toolbar "Prompt actions"` 之后） | `hasCompletedResponse` |
| 答案文本 | `toolbar "Prompt actions"` 与 `toolbar "Response actions"` 之间的 `paragraph` / `heading` / `strong` / `StaticText` 节点；过滤时间戳、`"36.5s"`、免责声明等 | `extractAnswer` |

其他关键实测：

- **多行一次写入**：`type_text` 一次写入含 `\n\n` 的中文提示词，输入框 `value` 原样保留换行，不会提前发送，Send 按钮保持可用。因此 `question` 与 `context` 可用空行拼接后一次写入（`buildExpertPrompt` 只做拼接，无模板）。
- **后台标签页**：`new_page(background=true)` + 显式 `pageId` 的点击/输入/轮询在后台正常工作，不抢前台焦点；生成与流式输出正常。
- **快照解析**：`take_snapshot` 名称中含 `expandable`/`haspopup` 等无 `=` 属性时，旧解析器会吞掉后续属性；已修复 `takeName` 并在 `state` 输出中验证。
- **compact vs verbose**：compact 快照可能裁剪 `toolbar "Response actions"` 与 `heading "Model"`；`waitForAnswer` 与选项定位统一使用 `verbose: true`。
- **上传目录限制**：`chrome-devtools-mcp` 默认只允许 OS 临时目录；通过 `--workspace=<root>` 传入允许的上传根目录（默认 Downloads、临时目录、项目目录，可配 `AISTUDIO_UPLOAD_ROOTS`），并在 `policy.ts` 侧二次校验绝对路径/媒体扩展名/大小上限。
- **端到端结果**：
  1. 算法题「无向图欧拉回路 O(V+E)」→ 46.1s，完整中文证明与伪代码；
  2. `测试1.png` + 文字提问 → 37.5s，Media resolution=High，正确识别犀牛及「无文字」；
  3. `测试1.mp3` + 系统提示词 `双语字幕制作` → 80.0s，Media resolution=High，输出 30 条带时间轴的中英双语字幕。
  三次问答均处于 `Temporary chat` 模式，本地日志保存在 `logs/conversations/`（默认滚动 20 条）。
