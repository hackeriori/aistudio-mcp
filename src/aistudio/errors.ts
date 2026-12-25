export class AIStudioError extends Error {
  readonly code: AIStudioErrorCode;
  readonly hint?: string;

  constructor(code: AIStudioErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "AIStudioError";
    this.code = code;
    this.hint = hint;
  }
}

export type AIStudioErrorCode =
  | "INVALID_INPUT"
  | "LOGIN_REQUIRED"
  | "PAGE_NOT_READY"
  | "BUSY"
  | "NO_COMPOSER"
  | "NO_RESPONSE"
  | "ANSWER_TIMEOUT"
  | "BRIDGE_ERROR"
  | "TEMPORARY_CHAT_FAILED"
  | "SYSTEM_PROMPT_FAILED"
  | "SYSTEM_PROMPT_NOT_FOUND"
  | "MEDIA_RESOLUTION_FAILED"
  | "ATTACHMENT_FAILED"
  | "ATTACHMENT_TIMEOUT"
  | "INTERNAL";
