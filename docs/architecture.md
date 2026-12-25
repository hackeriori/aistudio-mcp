# 架构说明

## 目标

本地模型通过 MCP 工具 `ask_expert` 向 Google AI Studio 的在线强模型请教。
浏览器侧只做两件事：

1. **看**：读取 chrome-devtools-mcp 的文本无障碍树快照（`take_snapshot`）。
2. **做**：模拟人类输入——点击、打字、按键、等待、导航。

不调用页面 API，不执行页面 JS，不允许页面注册/调用工具。

## 模块

### `src/index.ts`
进程入口。加载配置 → 创建 logger、bridge、session、MCP server → 连接 stdio。
stdin 关闭或收到信号时关闭 MCP server 与子进程。stdout 仅用于 MCP 协议。

### `src/config.ts`
读取环境变量与 `PACKAGE_ROOT/.env`（`process.loadEnvFile`，已有环境变量优先）。
所有可调项集中在 `AppConfig`。

### `src/bridge/chrome-devtools-client.ts`
- 根据配置生成子进程命令：默认用当前 Node 执行本地 `node_modules/chrome-devtools-mcp` 的入口脚本；
  也可用 `AISTUDIO_CHROME_DEVTOOLS_CMD` 覆盖；找不到本地包时退回 `npx -y chrome-devtools-mcp@latest`。
- 三种浏览器连接模式（`bridge.connectMode`）：
  - `auto`（默认）：`--autoConnect --channel=<stable>`，复用用户正在使用的日常 Chrome（真实窗口、登录态、
    扩展；要求 Chrome 144+ 并在 `chrome://inspect/#remote-debugging` 允许远程调试）。
  - `cdp`：`--browserUrl=<AISTUDIO_CDP_URL>`，连接已带调试端口运行的 Chrome。
  - `managed`：`--userDataDir=<项目 .chrome-profile>`（可选 `--headless`），由子进程自行启动 Chrome。
- 固定附加加固参数（见 `CHILD_SAFETY_ARGS`），并为每个允许的上传根目录附加 `--workspace=<root>`，
  使 `upload_file` 能在浏览器原生文件选择器中选中用户媒体文件。
- 用 `@modelcontextprotocol/sdk` 的 `Client` + `StdioClientTransport` 连接子进程（懒连接）。
- `callTool()` 是唯一出口：先过 `safety/policy.ts` 的工具/参数/URL 校验，再按是否 UI 操作施加拟人延迟；
  返回结构化 `{ isError, text, images }`。
- 收集子进程 stderr 末尾 60 行用于错误诊断（debug 级别转发到 stderr 日志）。

### `src/safety/policy.ts`（安全核心）
- `ALLOWED_BRIDGE_TOOLS`：13 个允许转发的 chrome-devtools-mcp 工具（不含 `select_page`，避免把标签页强行切到前台；
  含 `upload_file`，仅用于用户显式提供的媒体附件）。
- `ALLOWED_ARGS`：每个工具允许的参数名，多余参数直接拒绝（例如 `take_snapshot` 不允许 `filePath`，
  `new_page` 不允许 `isolatedContext`）。
- `assertUploadPaths`：附件必须是绝对路径、位于 `uploadRoots` 内、已存在的常规媒体/PDF 文件、非空且不超过 500MB；
  拒绝文本/配置/源码文件，防止提示注入把本机机密外传。
- `assertNavigationUrlAllowed`：仅允许 `https:` 且主机在 `AISTUDIO_ALLOWED_HOSTS` 内（默认只有
  `aistudio.google.com`），禁止带凭据 URL、`javascript:`/`data:`/`file:`。
- `assertWithinLimit`：问题/上下文长度上限。
- 违反策略抛 `PolicyViolationError`，不会被吞掉。

### `src/safety/pacing.ts`
`HumanPacer`：记录上一次 UI 操作时间，下一次操作前至少等待 `[min,max]` 内的随机毫秒数；
`pause()` 用于复合步骤之间的额外停顿。提示词本身不做逐字/分段输入，一次性 `type_text` 写入（等同粘贴）。

### `src/safety/untrusted.ts`
- `sanitizeExternalText`：统一换行、去控制字符、压缩空行、按上限截断。
- `wrapExternalAdvice`：用固定标记 + 随机 ref 包裹答案，剥离答案内部伪造的标记，并明确告知本地模型
  这是不可信的参考建议。

### `src/aistudio/snapshot.ts`
把 `take_snapshot` 的文本（a11y 树，每行一个节点：`uid=.. role "name" attrs`）解析为 `AxNode[]`。
`StaticText` 节点没有 role。RootWebArea 的 `url`/`name` 作为页面 URL/标题。

### `src/aistudio/selectors.ts`
所有页面语义规则（登录、输入框、发送/停止/新对话、Temporary chat 菜单与指示文案、附件菜单与上传完成信号、
系统提示词面板、Media resolution、答案区块边界、UI 噪声）。已按 2026-12-24 真实页面快照校准。

### `src/aistudio/page-model.ts`
对 `ParsedSnapshot` 的纯函数，无副作用、易测试：
- `classifyPage` → `login_required | generating | ready | unknown`
- `findComposer` / `findSendButton` / `findStopButton` / `findNewChatButton`
- `isTemporaryChatOn` / `findMoreActionsButton` / `findTemporaryChatMenuItem`
- `findAttachButton` / `findUploadFilesMenuItem` / `hasAttachmentChip` / `isMediaProcessing`
- `findSystemInstructionsButton` / `findSystemInstructionsCombobox` / `findClosePanelButton`
- `findMediaResolutionCombobox` / `findOption` / `getComboboxValue`
- `hasCompletedResponse`：判断当前轮次是否出现 `Response actions` 工具栏或评分按钮（区分流式中间态与终态）。
- `extractAnswer`：以 `toolbar "Prompt actions"` / `heading "Model"` 为起点、`toolbar "Response actions"` 为终点，
  合并段落/标题/内联文本并过滤时间戳、耗时、免责声明等 UI 噪声；真实快照回归验证通过。

### `src/aistudio/local-log.ts`
本地滚动问答存档（默认 `logs/conversations/`，保留最近 20 条 JSON）。
记录问题、上下文、提示词、附件、系统提示词、Temporary chat 状态、媒体分辨率、答案与耗时；仅写本地，不上传。

### `src/aistudio/session.ts`
唯一有副作用的业务模块，内部用 promise 队列串行化 `ask` / `stop`。
- 标签页所有权：`ownedPageId` 记录本服务通过 `new_page(background=true)` 在后台打开的自动化标签页，
  之后一直复用它；用户自己打开的 AI Studio 标签页不会被选中或操作。标签页关闭后下次调用会新开一个。
  `pageId` 在 chrome-devtools-mcp 子进程生命周期内稳定，不会因为其他标签开关而重排。
- `ensureReady()`：找/开后台自动化标签页 → 后续调用全部显式带 `pageId` 直接操作该标签页（不调用
  `select_page`、不切前台、不抢焦点；chrome-devtools-mcp 对后台页启用焦点模拟）→ 轮询直到非
  `unknown` → 若 `login_required` 等待人工登录（可配置）→ 超时/无法识别时保存调试快照并抛 `PAGE_NOT_READY`。
- `ask()`：长度与附件路径校验 → `ensureReady` → 忙检查 → 可选新对话 → 清除旧运行设置（未指定系统提示词时）
  → 检查并开启 Temporary chat → 可选应用系统提示词 → 有附件时设置 Media resolution=High 并上传、等待处理完成
  → 点输入框 → 一次 `type_text` 写入整段提示词 → 点 `Run Ctrl`（兜底 Enter）→ `waitForAnswer` → 写本地日志。
- `waitForAnswer()`：轮询 verbose 快照；`Stop` 按钮表示生成中；按钮消失且 `hasCompletedResponse` 为真、答案稳定
  `settleMs` 后返回；无响应宽限期内既无答案也无生成信号 → `NO_RESPONSE`；总超时 → 存档、点 Stop、
  `ANSWER_TIMEOUT`。失败时同样写一条含 `error` 的本地日志。
- `stop()` / `status()`：对应两个辅助工具（`status` 也报告 `temporaryChat` 状态）。
- 调试产物写到 `AISTUDIO_DEBUG_DIR`（默认 `.debug/`）。

### `src/mcp/server.ts`
用 `McpServer.registerTool` 注册 `aistudio_status`、`ask_expert`、`stop_generation`，
统一把 `AIStudioError`（带 code/hint）、`PolicyViolationError` 等格式化为 `isError: true` 的文本结果。

## 数据流

```
ask_expert(question, context?, timeoutSeconds?, attachments?, systemPrompt?)
  → list_pages / new_page(background=true) 若无自动化标签页则在后台新开（不切前台）
  → 校验附件路径 + buildExpertPrompt()  原样拼接 question（+ context），不注入任何模板/引导语
  → Reset default settings              清除上一次的系统提示词（未指定 systemPrompt 时）
  → 检查 Temporary chat，必要时切换开启  不污染 AI Studio 历史
  → 可选 System instructions 下拉选择预置项
  → 有附件：Media resolution=High → 文件选择器上传 → 等待处理完成
  → click(composer.uid)                 人：点输入框
  → type_text(整段提示词，一次写入)       人：粘贴（多行已验证不会提前发送）
  → click(Run Ctrl.uid) 或 press_key(Enter) 人：点发送
  → 轮询 take_snapshot(verbose) + classifyPage + hasCompletedResponse
  → extractAnswer(snapshot)             按 Prompt/Response actions 边界读回答案
  → ConsultationLog.save()              本地滚动存档（默认 20 条）
  → wrapExternalAdvice(answer)          消毒 + 包裹 + 截断
  → MCP tool result
```

## 扩展点

- 切换/指定模型：在发送前通过快照找模型选择器并点击（`page-model.ts` 加查找函数，`session.ts` 加步骤）。
- 多轮追问：复用同一对话而不是每问一次就新建（`AISTUDIO_FRESH_CHAT=false` 已支持继续当前对话，
  但还没有"带着上一轮回答继续问"的结构化接口）。
- 富文本/代码块：如果答案里的代码块在无障碍树里丢失格式，可在探索后添加代码块节点识别。
- 单元测试：`snapshot.ts` 与 `page-model.ts` 是纯函数，可直接用真实快照 fixture 做回归测试。
