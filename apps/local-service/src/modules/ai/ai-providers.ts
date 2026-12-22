import type { AiModel, AiProviderId } from '@tiger-developer-platform/contracts';

export interface ProviderDefinition {
  id: AiProviderId;
  label: string;
  /** Base of the API, without a slash at the end; only a suggestion when `editableUrl`. */
  baseUrl: string;
  editableUrl: boolean;
  needsKey: boolean;
  needsSignIn?: boolean;
  keyUrl: string | null;
  /** Fixed choice of models; empty: read from the provider. The first one is the default. */
  models: AiModel[];
  /** "object": the API has no JSON schema output, only plain JSON. */
  output: 'schema' | 'object';
  /** Path that checks a key when the model list is public. */
  keyCheckPath?: string;
}

const cloud = { editableUrl: false, needsKey: true, models: [] as AiModel[], output: 'schema' as const };

/**
 * Anthropic has its own API, GitHub Copilot its SDK; all others are called through the
 * OpenAI-compatible one they offer. Models are not listed here for them: the
 * lists change often, so they are read with the user's key.
 */
export const AI_PROVIDERS: ProviderDefinition[] = [
  {
    ...cloud,
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com',
    keyUrl: 'https://platform.claude.com',
    models: [
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', hint: 'Best at finding the cause' },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', hint: 'Balanced, about half the price' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'Fastest and cheapest' },
    ],
  },
  { ...cloud, id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com' },
  {
    ...cloud,
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com',
  },
  { ...cloud, id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai' },
  { ...cloud, id: 'xai', label: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai' },
  {
    ...cloud,
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com',
    output: 'object',
  },
  { ...cloud, id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com' },
  {
    ...cloud,
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai',
    keyCheckPath: '/key',
  },
  { ...cloud, id: 'copilot', label: 'GitHub Copilot', baseUrl: '', needsKey: false, needsSignIn: true, keyUrl: null },
  { ...cloud, id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', editableUrl: true, needsKey: false, keyUrl: null },
  { ...cloud, id: 'custom', label: 'Other (OpenAI-compatible)', baseUrl: '', editableUrl: true, needsKey: false, keyUrl: null },
];

export const providerById = (id: string | undefined) => AI_PROVIDERS.find((provider) => provider.id === id);
