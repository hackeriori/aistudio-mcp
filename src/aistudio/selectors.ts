/**
 * 关于 Google AI Studio 网页 UI 的语义提示。
 *
 * 我们从不使用 CSS 选择器或页面 API：所有元素都通过 chrome-devtools-mcp
 * `take_snapshot` 返回的无障碍树进行定位。
 *
 * 状态：已于 2026-12-24 在真实的 Google AI Studio 页面上验证
 * （参见 .debug/explore/*.snapshot.txt 和 docs/exploration-checklist.md）。
 * 所有 UI 文本模式都集中放在这里，这样适配 UI 变化时只需修改本文件。
 */

export const AISTUDIO = {
  host: "aistudio.google.com",

  /** 表示“用户必须登录 / 选择账户”的 URL 模式。 */
  loginUrlPatterns: [/accounts\.google\.com/i, /\/signin/i, /serviceLogin/i],

  /** 表示未登录状态的按钮/链接名称。 */
  loginButtonNames: [/^sign in$/i, /^log in$/i, /^sign in with google$/i],

  /** 提示词输入框（角色为 textbox / combobox）的无障碍名称。 */
  composerRoles: ["textbox", "combobox"] as readonly string[],
  composerNamePatterns: [
    /^enter a prompt$/i,
    /type something/i,
    /start typing/i,
    /ask gemini/i,
    /^prompt$/i,
    /^message$/i,
  ],

  /** 发送按钮的无障碍名称（已验证：`button "Run Ctrl"`）。 */
  sendButtonNames: [/^run\b/i, /^send\b/i, /^send message$/i, /^send prompt$/i, /^submit$/i],

  /** 已上传文件仍在处理时，发送按钮上的描述。 */
  mediaProcessingDescription: /media is processing/i,

  /** 生成回答期间显示的停止按钮无障碍名称（已验证：`button "Stop"`）。 */
  stopButtonNames: [/^stop$/i, /stop response/i, /stop generating/i, /stop run/i, /cancel generation/i],

  /** 用于每次从空白状态开始咨询的“New chat”/“Clear”控件。 */
  newChatButtonNames: [/^new chat$/i, /^new prompt$/i, /start new chat/i],

  /** 打开包含“Temporary chat”菜单项的“More actions”按钮。 */
  moreActionsButtonNames: [/^查看更多操作$/i, /^more options$/i, /^more actions$/i],

  /** 用于切换“临时聊天”模式的菜单项。 */
  temporaryChatMenuItemNames: [/^temporary chat$/i, /^临时聊天$/i],

  /**
   * 仅在“临时聊天”开启时才会出现的静态文本。
   * 已验证：`" Your conversation won’t be saved automatically"` 和
   * `"Your conversations won't be saved. However, any files you upload..."`。
   * 有意不使用单独的“Temporary chat”标签，因为即使临时模式关闭，
   * 打开菜单时它也会作为菜单项出现。
   */
  temporaryChatOnTextPatterns: [
    /won[’']t be saved automatically/i,
    /your conversations won[’']t be saved/i,
  ],

  /** 输入框的附件按钮及其“Upload files”菜单项。 */
  attachButtonNames: [/^insert images/i, /^upload files$/i, /^attach files?$/i],
  uploadFilesMenuItemNames: [/^upload files$/i, /^上传文件$/i],

  /** 已上传附件标签上显示的按钮；移除附件后消失。 */
  attachmentRemoveButtonNames: [/^remove media$/i, /^remove attachment$/i],

  /** “Run settings”侧边面板的控件。 */
  runSettingsHeadingNames: [/^run settings$/i],
  resetDefaultSettingsNames: [/^reset default settings$/i, /^重置默认设置$/i],
  closeRunSettingsNames: [/^close run settings panel$/i, /^关闭运行设置面板$/i],
  advancedSettingsButtonNames: [/^高级设置$/i, /^advanced settings$/i],

  /** “System instructions”面板的控件（已保存的预设存放在本地存储中）。 */
  systemInstructionsButtonNames: [/^system instructions$/i, /^系统指令$/i],
  closeSystemInstructionsNames: [/^关闭面板$/i, /^close panel$/i],

  /** “媒体分辨率”下拉框（位于“高级设置”内）和“高”选项。 */
  mediaResolutionComboboxNames: [/^media resolution$/i, /^媒体分辨率$/i],
  mediaResolutionHighOptionNames: [/^high$/i, /^高$/i],

  /** 在对话快照中标记助手轮次起止的标记。 */
  modelHeadingNames: [/^model\b/i],
  responseActionsToolbarNames: [/^response actions$/i],

  /**
   * 从快照提取模型回答时，其无障碍名称绝不应被视为回答文本的 UI 界面元素。
   */
  uiNoiseNames: [
    /^(send|stop|run|settings|menu|close|copy|复制|thumbs up|thumbs down|share|more options|new chat|save|delete|edit|retry|regenerate|rerun this turn|export|open|upload|mic|microphone|attach|add|thought|good response|bad response|view full image|download|下载|make this an app)$/i,
    /^google ai 模型可能会出错/i,
    /^use arrow up and arrow down to select a turn/i,
  ],

  /**
   * 表示生成已结束的稳定且人类可见的标记。
   * 已验证：`toolbar "Response actions"` 内的 `button "复制"` / `"Good response"` /
   * `"Bad response"` / `"Rerun this turn"`。
   */
  answerCompleteButtonNames: [
    /^(copy|复制|copy response|good response|bad response|regenerate|rerun this turn|more options)$/i,
  ],
} as const;
