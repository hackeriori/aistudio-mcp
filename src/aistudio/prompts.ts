export interface ExpertPromptInput {
  question: string;
  context?: string;
}

/**
 * Prompt sent to the online model.
 *
 * The question is sent verbatim: we never wrap it in an "expert advice"
 * template or inject our own instructions. When the user requests a saved
 * system instruction preset, that preset is selected in AI Studio and governs
 * the response on its own.
 */
export function buildExpertPrompt(input: ExpertPromptInput): string {
  const question = input.question.trim();
  const context = input.context?.trim();
  return context ? `${question}\n\n${context}` : question;
}
