/**
 * Registers `server.ts` with pi as the `scripted` provider, model
 * `scripted/scripted`, at the port in `MTG_SCRIPTED_MODEL_PORT` (required). Load it with
 * `pi -e` beside the deck builder; `e2e.sh` does.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function scriptedProvider(pi: ExtensionAPI): void {
  const port = process.env['MTG_SCRIPTED_MODEL_PORT'];
  if (port === undefined)
    throw new Error('MTG_SCRIPTED_MODEL_PORT is unset: start server.ts first');
  pi.registerProvider('scripted', {
    name: 'Scripted',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'scripted',
    api: 'openai-completions',
    models: [
      {
        id: 'scripted',
        name: 'Scripted deck builder',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  });
}
