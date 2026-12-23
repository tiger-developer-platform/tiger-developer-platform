import type { AiProvider, AiProviderId, AiSettings } from '@tiger-developer-platform/contracts';

export interface ChatModel {
  provider: AiProviderId;
  model: string;
}

/** Providers a question can be sent to: with a saved key, or a model chosen when they need none. */
export const usableProviders = (settings: AiSettings): AiProvider[] =>
  settings.enabled ? settings.providers.filter((provider) => (provider.needsKey ? provider.hasKey : Boolean(provider.model) && (provider.needsSignIn || Boolean(provider.baseUrl)))) : [];

const works = ({ provider, model }: ChatModel, usable: AiProvider[]) => {
  const found = usable.find((item) => item.id === provider);
  return Boolean(found && model && (!found.models.length || found.models.some((item) => item.id === model)));
};

/** The first of the wanted models that can be used, else the one in the settings. */
export function pickModel(settings: AiSettings, ...wanted: Array<ChatModel | null | undefined>): ChatModel | null {
  const usable = usableProviders(settings);
  const saved = [...usable].sort((a, b) => Number(b.id === settings.provider) - Number(a.id === settings.provider)).map(({ id, model }) => ({ provider: id, model }));
  const found = [...wanted, ...saved].find((item) => item && works(item, usable));
  return found ? { provider: found.provider, model: found.model } : null;
}

export const modelLabel = (providers: AiProvider[], { provider, model }: ChatModel) =>
  providers.find((item) => item.id === provider)?.models.find((item) => item.id === model)?.label ?? model;
export const providerLabel = (providers: AiProvider[], id: AiProviderId | null) => providers.find((item) => item.id === id)?.label ?? id ?? '';
