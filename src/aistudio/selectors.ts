/**
 * Semantic hints about the Google AI Studio web UI.
 *
 * We never use CSS selectors or page APIs: everything is located through the
 * accessibility tree returned by chrome-devtools-mcp `take_snapshot`.
 *
 * STATUS: verified against the live Google AI Studio page on 2026-12-24
 * (see .debug/explore/*.snapshot.txt and docs/exploration-checklist.md).
 * Keep all UI text patterns here so adjusting to UI changes only touches this
 * file.
 */

export const AISTUDIO = {
  host: "aistudio.google.com",

  /** URL patterns that mean "the user must sign in / pick an account". */
  loginUrlPatterns: [/accounts\.google\.com/i, /\/signin/i, /serviceLogin/i],

  /** Button/link names that indicate a signed-out state. */
  loginButtonNames: [/^sign in$/i, /^log in$/i, /^sign in with google$/i],

  /** Accessible names of the prompt composer (role textbox / combobox). */
  composerRoles: ["textbox", "combobox"] as readonly string[],
  composerNamePatterns: [
    /^enter a prompt$/i,
    /type something/i,
    /start typing/i,
    /ask gemini/i,
    /^prompt$/i,
    /^message$/i,
  ],

  /** Send button accessible names (verified: `button "Run Ctrl"`). */
  sendButtonNames: [/^run\b/i, /^send\b/i, /^send message$/i, /^send prompt$/i, /^submit$/i],

  /** Description on the Send button while an uploaded file is still processing. */
  mediaProcessingDescription: /media is processing/i,

  /** Stop button accessible names shown while a response is being generated (verified: `button "Stop"`). */
  stopButtonNames: [/^stop$/i, /stop response/i, /stop generating/i, /stop run/i, /cancel generation/i],

  /** "New chat" / "Clear" controls used to start each consultation from a clean slate. */
  newChatButtonNames: [/^new chat$/i, /^new prompt$/i, /start new chat/i],

  /** "More actions" button that opens the menu containing "Temporary chat". */
  moreActionsButtonNames: [/^查看更多操作$/i, /^more options$/i, /^more actions$/i],

  /** Menu item that toggles Temporary chat mode. */
  temporaryChatMenuItemNames: [/^temporary chat$/i, /^临时聊天$/i],

  /**
   * Static text that is ONLY present when Temporary chat is ON.
   * Verified: `" Your conversation won’t be saved automatically"` and
   * `"Your conversations won't be saved. However, any files you upload..."`.
   * Deliberately not the bare "Temporary chat" label, which also appears as a
   * menu item when the menu is open even if temporary mode is OFF.
   */
  temporaryChatOnTextPatterns: [
    /won[’']t be saved automatically/i,
    /your conversations won[’']t be saved/i,
  ],

  /** Composer attachment button and its "Upload files" menu item. */
  attachButtonNames: [/^insert images/i, /^upload files$/i, /^attach files?$/i],
  uploadFilesMenuItemNames: [/^upload files$/i, /^上传文件$/i],

  /** Button shown on an uploaded attachment chip; disappears when removed. */
  attachmentRemoveButtonNames: [/^remove media$/i, /^remove attachment$/i],

  /** Run settings side panel controls. */
  runSettingsHeadingNames: [/^run settings$/i],
  resetDefaultSettingsNames: [/^reset default settings$/i, /^重置默认设置$/i],
  closeRunSettingsNames: [/^close run settings panel$/i, /^关闭运行设置面板$/i],
  advancedSettingsButtonNames: [/^高级设置$/i, /^advanced settings$/i],

  /** System instructions panel controls (saved presets live in local storage). */
  systemInstructionsButtonNames: [/^system instructions$/i, /^系统指令$/i],
  closeSystemInstructionsNames: [/^关闭面板$/i, /^close panel$/i],

  /** Media resolution combobox (inside 高级设置) and the High option. */
  mediaResolutionComboboxNames: [/^media resolution$/i, /^媒体分辨率$/i],
  mediaResolutionHighOptionNames: [/^high$/i, /^高$/i],

  /** Markers delimiting the assistant turn in the conversation snapshot. */
  modelHeadingNames: [/^model\b/i],
  responseActionsToolbarNames: [/^response actions$/i],

  /**
   * UI chrome whose accessible names should never be treated as answer text
   * when extracting the model response from a snapshot.
   */
  uiNoiseNames: [
    /^(send|stop|run|settings|menu|close|copy|复制|thumbs up|thumbs down|share|more options|new chat|save|delete|edit|retry|regenerate|rerun this turn|export|open|upload|mic|microphone|attach|add|thought|good response|bad response|view full image|download|下载|make this an app)$/i,
    /^google ai 模型可能会出错/i,
    /^use arrow up and arrow down to select a turn/i,
  ],

  /**
   * A stable, human-visible marker that generation has finished.
   * Verified: `button "复制"` / `"Good response"` / `"Bad response"` /
   * `"Rerun this turn"` inside `toolbar "Response actions"`.
   */
  answerCompleteButtonNames: [
    /^(copy|复制|copy response|good response|bad response|regenerate|rerun this turn|more options)$/i,
  ],
} as const;
