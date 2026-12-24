export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini'

// The OpenAI models offered in the editor's settings dialog
// (src/components/editor/settings-dialog.tsx, where they are prefixed with `openai/`).
const OPENAI_MODELS = new Set([
  'gpt-3.5-turbo',
  'gpt-3.5-turbo-instruct',
  'gpt-4-turbo',
  'gpt-4.1',
  'gpt-4.1-mini',
  'gpt-4.1-nano',
  'gpt-4o',
  'gpt-4o-mini',
  'gpt-5',
  'gpt-5-codex',
  'gpt-5-mini',
  'gpt-5-nano',
  'gpt-oss-120b',
  'gpt-oss-20b',
  'o1',
  'o3',
  'o3-mini',
  'o4-mini',
])

/**
 * The OpenAI model id to use for a client-supplied `model`: an allowlisted id,
 * with or without the `openai/` prefix the UI sends, else the default.
 */
export function resolveOpenAIModel(model: unknown): string {
  if (typeof model !== 'string') return DEFAULT_OPENAI_MODEL
  const id = model.startsWith('openai/') ? model.slice('openai/'.length) : model
  return OPENAI_MODELS.has(id) ? id : DEFAULT_OPENAI_MODEL
}
