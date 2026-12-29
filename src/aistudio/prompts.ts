export interface ExpertPromptInput {
  question: string;
  context?: string;
}

/**
 * 发送给在线模型的提示词。
 *
 * 问题会原样发送：我们绝不把它包装进“专家建议”模板，也不注入自己的指令。
 * 当用户请求某个已保存的系统指令预设时，会在 AI Studio 中选中该预设，
 * 由它自行决定回复。
 */
export function buildExpertPrompt(input: ExpertPromptInput): string {
  const question = input.question.trim();
  const context = input.context?.trim();
  return context ? `${question}\n\n${context}` : question;
}
