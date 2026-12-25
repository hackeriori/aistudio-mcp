# aistudio-mcp

让本地大模型通过 MCP，向 Google AI Studio 里的更强在线模型请教的"外脑"工具。

它不调用任何 AI Studio 页面 API，也不在页面里执行 JavaScript：而是通过
`chrome-devtools-mcp` 连接**你自己正在使用的日常 Chrome**（有头、可见），像人一样点开
AI Studio 标签页、点击输入框、把问题一次性写入（等同粘贴）、点发送、等生成结束，
再从无障碍树快照（accessibility snapshot）里读回答案。自动化标签页始终在后台，不会切到前台
抢走焦点；你想看的时候切到那个 AI Studio 标签页，就能看到它提了什么、回答到了哪一步。

> 当前阶段：**M2 已完成真实页面校准与端到端验证**。页面定位规则
> （`src/aistudio/selectors.ts`）已依据 2026-12-24 的真实 AI Studio 无障碍树校准，
> 覆盖 Temporary chat、附件上传、系统提示词、媒体分辨率与答案提取。
> 探索结论见 [docs/exploration-checklist.md](docs/exploration-checklist.md)。

---

## 三条红线

1. **不调用页面 API**：不 fetch / XHR / 不执行页面 JS。桥接层只放行 13 个白名单工具
   （快照、截图、点击、输入、按键、悬停、等待、导航、标签页管理、文件选择器上传），`evaluate_script`、
   网络抓包、控制台等一律被 `src/safety/policy.ts` 拒绝；子进程还以
   `--no-javascript-evaluation --no-category-network --no-category-performance --no-category-memory`
   启动。附件路径先在本地校验为绝对路径、位于允许的上传目录内、媒体/PDF 扩展名且大小受限，
   再交给浏览器原生文件选择器。
2. **页面不能调用工具**：不启用 WebMCP / 第三方工具发现（chrome-devtools-mcp 默认关闭，
   本项目永远不打开）；页面文本只作为不可信数据返回给本地模型，不驱动任何流程。
3. **只用于复杂问题**：工具描述明确要求本地模型只在真正卡住、需要高质量推理/方案/评审时
   调用；一次只问一个自包含的问题，不把整仓库或隐私数据倒进去。

## 工作方式

- **复用你的日常 Chrome（默认）**：`chrome-devtools-mcp --autoConnect` 连接到本机正在运行的
  Google Chrome（stable 通道），使用你真实的窗口、登录态、Cookie、扩展和网络环境——不另起
  profile、不无头。更像真人在用自己的浏览器，也方便你直接围观。
- **只操作自己开的标签页**：`ask_expert` 第一次调用时会在当前 Chrome **后台**新开一个 AI Studio
  标签页作为"自动化标签页"，之后一直复用它（你手动关掉才会再开）。你自己原本开着的 AI Studio
  标签页不会被碰。
- **直接写入，不分段打字**：问题生成好后用一次 `type_text` 整段写入输入框（类似复制粘贴），
  不模拟逐字/分段输入。拟人化只保留在**操作之间**的随机停顿（点输入框 → 停顿 → 写入 → 停顿 → 点发送）。
- **可围观，但不打扰**：不调用 `select_page`、不把自动化标签页切到前台，提问全程留在后台，
  不会切走你正在看的标签页或抢焦点；你想看的时候自己切过去即可看到提问和回答过程。
- **不污染 AI Studio 历史**：每次提问前检查 `Temporary chat` 状态，若未开启则从「查看更多操作」菜单
  切换开启；问答另存到本地滚动日志（默认保留最近 20 条，位于 `logs/conversations/`）。
- **附件与系统提示词**：`attachments` 通过文件选择器上传并等待「Media is processing...」结束后才提交，
  有附件时把 `Media resolution` 设为 `High`；`systemPrompt` 可按名称选用你已保存的系统提示词
  （如 `双语字幕制作`），未指定时先 `Reset default settings` 清除旧的系统提示词（不删除预置项）。

## 架构

```
本地大模型 (MCP Host)
   │   MCP stdio: aistudio_status / ask_expert / stop_generation
   ▼
aistudio-mcp (本项目, TypeScript)
   │   ├─ src/aistudio/session.ts     页面状态机：找/开自动化标签页 → 识别登录/就绪/生成中 →
   │   │                              新建对话 → 点输入框 → 整段写入 → 发送 → 轮询答案
   │   ├─ src/safety/policy.ts        工具/参数/导航 URL 白名单 + 长度限制
   │   ├─ src/safety/pacing.ts        操作间随机延迟
   │   └─ src/safety/untrusted.ts     把外部答案包成"不可信参考建议"
   │   MCP client (stdio)
   ▼
chrome-devtools-mcp 子进程（加固参数，--autoConnect）
   │   CDP
   ▼
你正在使用的 Chrome（有头、可见、真实登录态）
   └─ 自动化标签页: https://aistudio.google.com/
```

## 目录结构

```
aistudio-mcp/
├─ src/
│  ├─ index.ts                    入口：组装依赖、连接 stdio、优雅退出
│  ├─ config.ts                   环境变量 / .env 配置
│  ├─ logger.ts                   stderr 日志（stdout 只留给 MCP 协议）
│  ├─ bridge/
│  │  └─ chrome-devtools-client.ts  启动 chrome-devtools-mcp 子进程并作为 MCP client 调它
│  ├─ aistudio/
│  │  ├─ session.ts               核心流程：临时聊天/系统提示词/媒体分辨率/附件上传/提问/日志
│  │  ├─ page-model.ts            快照解析后的纯函数：分类状态、定位控件、判断完成、提取答案
│  │  ├─ selectors.ts             ★ 已校准的页面文案/角色规则（UI 改版时主要改这里）
│  │  ├─ snapshot.ts              无障碍树文本快照解析器
│  │  ├─ prompts.ts               给在线模型的提问模板
│  │  ├─ local-log.ts             本地滚动问答存档（默认 20 条）
│  │  └─ errors.ts                错误码与提示
│  ├─ safety/
│  │  ├─ policy.ts                工具/参数/URL 白名单（安全核心）
│  │  ├─ pacing.ts                操作间随机延迟
│  │  └─ untrusted.ts             外部答案消毒与包裹
│  ├─ mcp/server.ts               暴露给本地模型的 3 个工具
│  └─ util/sleep.ts               小工具
├─ scripts/
│  ├─ explore.ts                  页面探索 CLI（npm run explore -- ...）
│  └─ start-chrome.ps1            备用：启动带调试端口的独立 Chrome（cdp 模式用）
├─ docs/
│  ├─ architecture.md             模块职责与扩展点
│  └─ exploration-checklist.md    ★ 下一步探索 AI Studio 页面的步骤清单
└─ .env.example
```

## 快速开始

要求：Node.js ≥ 20.19（当前机器是 24.x）、Google Chrome 144+。

```powershell
cd D:\learn\aistudio-mcp
npm install
npm run build
```

### 让 Chrome 允许复用（一次设置）

默认模式（`auto`）通过 `chrome-devtools-mcp --autoConnect` 连接你**已经打开的日常 Chrome**。
这要求 Chrome 开启了远程调试入口：

1. 在 Chrome 地址栏打开 `chrome://inspect/#remote-debugging`，按页面提示开启远程调试开关；
2. 如果 Chrome 弹出"是否允许调试/连接"的确认，请允许；
3. 保持 Chrome 运行即可（不需要重启，也不需要关掉现有标签页）。

按 `chrome-devtools-mcp` 的提示，连不上时它会报：
`Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.`
首次连接可能要 10–15 秒用来发现浏览器，之后每次调用都很快。

> 你的机器上已经实测 `--autoConnect --channel=stable` 能连上当前日常 Chrome。
> 如果之后 Chrome 升级或策略变化导致连不上，还有两个备用模式（见下）。

### 三种浏览器连接模式

| 模式 | 配置 | 说明 |
| --- | --- | --- |
| `auto`（默认） | 无需配置 | 复用日常 Chrome：真实 profile、Cookie、扩展、可见窗口 |
| `cdp` | `AISTUDIO_CDP_URL=http://127.0.0.1:9333` | 连接一个用 `--remote-debugging-port` 启动的 Chrome；可用 `npm run start-chrome` 启动独立的 `.chrome-profile` 浏览器 |
| `managed` | `AISTUDIO_CONNECT_MODE=managed` | 退回旧行为：由桥自己启动一个带 `.chrome-profile` 的 Chrome 窗口（默认也有头） |

`AISTUDIO_CDP_URL` 设置后自动视为 `cdp` 模式；否则默认 `auto`。

### 在 OpenCode 里注册为 MCP server

编辑 `~/.config/opencode/opencode.json`（合并到已有 `mcp` 字段）。默认 auto 模式不需要任何环境变量：

```json
{
  "mcp": {
    "aistudio": {
      "type": "local",
      "command": ["node", "D:\\learn\\aistudio-mcp\\dist\\index.js"]
    }
  }
}
```

需要指定模式时再加 `"environment"`，例如 `{ "AISTUDIO_CONNECT_MODE": "managed" }`。
本项目会**自己启动**一个独立的 `chrome-devtools-mcp` 子进程，不依赖 opencode.json 里已有的
`chrome-devtools` 配置（那个配置里的 `ws://127.0.0.1:9222/devtools/browser/` 缺少 browser id，
且指向不明，不建议共用）。

### 探索页面（下一步）

```powershell
npm run explore -- pages              # 列出当前 Chrome 的标签页（含你自己的）
npm run explore -- open               # 在前台新开 AI Studio 标签页
npm run explore -- state 1            # 快照 + 状态分类 + 交互元素摘要
npm run explore -- snap 1             # 完整无障碍快照（存档到 .debug/explore/）
npm run explore -- shot 1             # 截图
npm run explore -- click 1 3_12       # 点击某个 uid（uid 来自最近一次快照）
npm run explore -- type 1 "hello"     # 在已聚焦的输入框里写入文本
npm run explore -- key 1 "Enter"
npm run explore -- raw take_snapshot '{"pageId":1}'
```

注意：`explore` 和 MCP server 是两个进程，各自有自己的 `pageId` 编号（`chrome-devtools-mcp`
按进程分配，页签关闭后不复用）。探索时以 `explore -- pages` 刚列出的 id 为准。
探索时可以看到：页面快照里的角色/名称是什么、输入框和发送按钮的 uid 怎么变、
发送后"停止生成"按钮叫什么、答案在无障碍树里长什么样。把这些结论填回
`selectors.ts` / `page-model.ts`，并在 `docs/exploration-checklist.md` 里打勾。

## 暴露给本地模型的 MCP 工具

| 工具 | 作用 |
| --- | --- |
| `aistudio_status` | 只读检查：桥是否连通、自动化标签页是否存在、当前是 `ready` / `generating` / `login_required` / `not_open` / `unknown` |
| `ask_expert` | 向在线模型提问一次，返回包裹在 `[EXTERNAL_MODEL_ADVICE_BEGIN] ... [EXTERNAL_MODEL_ADVICE_END]` 里的参考建议 |
| `stop_generation` | 停止正在进行的生成（超时后自动触发，也可以手动调用） |

`ask_expert` 的参数：

- `question`（必填）：一个聚焦、自包含的问题。
- `context`（可选）：在线模型看不到本地对话，需要的背景、约束、已尝试过的方案放这里。
- `timeoutSeconds`（可选）：等待答案的秒数，默认 180，最大 600。
- `attachments`（可选）：本地媒体/PDF 文件的绝对路径数组（图片、音频、视频、PDF）。通过文件选择器上传，
  检测到附件成功且「Media is processing...」结束后才发送；有附件时自动把 `Media resolution` 设为 `High`。
- `systemPrompt`（可选）：已保存的 AI Studio 系统提示词名称（如 `双语字幕制作`）。仅当用户明确要求使用某个
  系统提示词时传入；不传时自动清除上一次的系统提示词，避免串味。

示例（本地模型明确要求用 `双语字幕制作` 处理音频）：

```json
{
  "question": "请为这段音频制作中英双语字幕，按时间轴输出。",
  "systemPrompt": "双语字幕制作",
  "attachments": ["C:\\Users\\Administrator\\Downloads\\测试1.mp3"]
}
```

## 工作流程（ask_expert 内部）

1. 校验输入长度（`AISTUDIO_MAX_QUESTION_CHARS` / `AISTUDIO_MAX_CONTEXT_CHARS`）。
2. `list_pages` 找本服务之前开的"自动化标签页"：
   - 存在 → 复用（若被用户导航去了别的网站且不是登录页，会导航回 `AISTUDIO_URL`）；
   - 不存在（首次调用或你关掉了它）→ `new_page(background=true)` 在后台新开一个标签页并记住它。
   你自己开的 AI Studio 标签页不会被选中或改动。
3. 之后所有操作都按 `pageId` 直接作用于这个自动化标签页，**不调用 `select_page`、不切到前台**；
   它留在后台，你随时可以手动切过去查看。
4. `take_snapshot` → 解析 → 分类：
   - `login_required`：页面有登录按钮/在 Google 登录页 → 等待人工登录或报错 `LOGIN_REQUIRED`；
   - `unknown`：页面还没加载完 → 按 `AISTUDIO_POLL_INTERVAL_MS` 轮询到 `AISTUDIO_NAV_TIMEOUT_MS`；
   - `generating`：已有回答在生成 → 报 `BUSY`；
   - `ready`：继续。
5. 默认每个问题从新对话开始（`AISTUDIO_FRESH_CHAT`）：点"New chat"按钮，找不到就导航回 `AISTUDIO_URL`。
6. 未指定 `systemPrompt` 时点 `Reset default settings` 清除上一次的系统提示词；随后检查 `Temporary chat`
   指示文案，未开启则从「查看更多操作」→「Temporary chat」切换开启并二次确认。
7. 若指定 `systemPrompt`：打开 `System instructions` 面板，从下拉框选中同名预置项并关闭面板
   （不会删除你的预置项）。
8. 若有附件：把 `Media resolution` 设为 `High`（先展开「高级设置」），点「Insert images、videos、audio或files」
   →「Upload files」，通过 `upload_file` 走浏览器原生文件选择器，轮询直到附件卡片出现且
   `Media is processing...` 消失、发送按钮可用。
9. 找到输入框 → 点击聚焦 → **一次 `type_text` 写入整个提示词**（等同粘贴，不分段；已实测多行 `\n`
   会原样保留且不会提前发送）→ 短暂停顿。
10. 优先点击 `Run Ctrl` 发送按钮，找不到就按 `Enter`。
11. 轮询 verbose 快照：看到 `Stop` 按钮说明正在生成；按钮消失、出现 `Response actions` 工具栏 /
    `Good response` 按钮且提取出的答案稳定 `AISTUDIO_SETTLE_MS` 后返回；问答写入本地滚动日志。
    若 `AISTUDIO_NO_RESPONSE_GRACE_MS` 内既没答案也没生成信号，判定发送失败；超时则保存快照
    （和可选截图）、点 Stop、报 `ANSWER_TIMEOUT`。
9. 答案经过去控制字符、长度截断、标签转义后包裹返回。

所有点击/写入/按键/导航前都会插入 `AISTUDIO_ACTION_DELAY_MIN_MS`~`MAX_MS` 的随机延迟；
同一时刻只有一个提问在执行（内部队列串行化）。

## 配置

全部通过环境变量或项目根目录 `.env` 配置，详见 [.env.example](.env.example)。
最常用的几个：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AISTUDIO_CONNECT_MODE` | `auto`（设了 `AISTUDIO_CDP_URL` 时为 `cdp`） | `auto` 复用日常 Chrome；`cdp` 连接调试端口；`managed` 自启独立 Chrome |
| `AISTUDIO_CDP_URL` | 空 | `cdp` 模式的地址，如 `http://127.0.0.1:9333` |
| `AISTUDIO_CHROME_CHANNEL` | `stable`（auto 模式） | 连接的 Chrome 通道 |
| `AISTUDIO_URL` | `https://aistudio.google.com/` | 自动化标签页打开的地址 |
| `AISTUDIO_LOGIN_WAIT_MS` | `120000` | 未登录时等待人工登录的时长，0 为立即报错 |
| `AISTUDIO_FRESH_CHAT` | `true` | 每次提问前开新对话 |
| `AISTUDIO_REQUIRE_TEMPORARY_CHAT` | `true` | 每次提问前检查并开启 Temporary chat |
| `AISTUDIO_HIGH_MEDIA_RESOLUTION` | `true` | 有附件时把 Media resolution 设为 High |
| `AISTUDIO_LOG_DIR` / `AISTUDIO_LOG_RETENTION` | `logs/conversations` / `20` | 本地问答存档目录与滚动保留条数 |
| `AISTUDIO_UPLOAD_ROOTS` | Downloads、临时目录、项目目录 | 允许上传附件的目录（分号分隔） |
| `AISTUDIO_RESPONSE_TIMEOUT_MS` | `180000` | 默认等待答案的超时 |
| `AISTUDIO_ACTION_DELAY_MIN_MS` / `MAX_MS` | `400` / `1200` | 每个界面操作前的随机延迟 |
| `AISTUDIO_BRIDGE_TIMEOUT_MS` | `60000` | 单次 chrome-devtools-mcp 调用的超时（autoConnect 首次连接约 10–15 秒） |
| `AISTUDIO_DEBUG_SNAPSHOT` | `true` | 失败时把无障碍快照存到 `.debug/` |
| `AISTUDIO_HEADLESS` / `AISTUDIO_USER_DATA_DIR` / `AISTUDIO_VIEWPORT` | `false` / `.chrome-profile` / `1280x900` | 仅 `managed` 模式使用 |

## 常见问题排查

- **连不上 Chrome，报 `Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging`**：
  在 Chrome 里打开 `chrome://inspect/#remote-debugging` 按提示开启远程调试（或换 `cdp` / `managed` 模式）。
- **`LOGIN_REQUIRED`**：切到后台的 AI Studio 自动化标签页（或弹出的 Google 登录页）登录 Google 后重试；日常 Chrome 登录态
  通常已经满足。
- **`PAGE_NOT_READY`**：查看 `.debug/*-page-not-ready.snapshot.txt`，对照真实页面更新
  `src/aistudio/selectors.ts`。
- **`NO_RESPONSE`**：问题没发出去。看 `.debug/*-no-response.snapshot.txt` 里输入框是否还有文字、
  Send 按钮叫什么；如果一次写入的多行文本导致提前发送，我们会在探索阶段调整
  `prompts.ts`（例如改成单行格式）或输入方式。
- **`ANSWER_TIMEOUT`**：问题太难/页面卡住；可加大 `timeoutSeconds`，或先 `stop_generation` 再重试。
- **`BRIDGE_ERROR`**：chrome-devtools-mcp 子进程或 Chrome 出问题；错误里会附上子进程 stderr 末尾。
  把 `AISTUDIO_LOG_LEVEL=debug` 打开可以看到完整子进程输出。
- **多了一个 AI Studio 标签页**：自动化标签页由本服务创建并复用；MCP server 重启后会新建一个，
  旧的可以直接手动关闭。

## 使用注意

- 请遵守 Google AI Studio 的使用条款；本项目按"一个真人慢慢提问"的节奏工作，不要绕过限流或并发轰炸。
- 复用的是你自己的日常 Chrome：自动化标签页里不要同时做别的事，避免和脚本操作互相干扰。
- 在线模型的回答质量不保证，本地模型应把它当参考建议并自行验证。
- 提问内容会发送给 Google，不要放入密钥、密码、隐私数据。
- 首次使用前请先跑通探索清单；在 `selectors.ts` 未经真实页面验证之前，`ask_expert` 很可能停在
  `NO_COMPOSER` / `NO_RESPONSE`，这是预期行为。
