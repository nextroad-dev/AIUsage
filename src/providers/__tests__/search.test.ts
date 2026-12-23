import { isConnectableProvider, providers } from '@/providers/registry';
import { matchProviders } from '@/providers/search';

const connectable = providers.filter(isConnectableProvider);
const names = (q: string) => matchProviders(connectable, q).map((p) => p.name);

describe('provider search', () => {
  it('lists everything for an empty query', () => {
    expect(matchProviders(connectable, '  ')).toHaveLength(connectable.length);
  });

  it('matches names and ids, ignoring case, spaces and punctuation', () => {
    expect(names('OpenAI')).toEqual(['ChatGPT / Codex', 'OpenAI Open Platform']);
    expect(names('ChatGPT Plus')).toEqual(['ChatGPT / Codex']);
    expect(names('cline')).toEqual(['Cline / ClinePass']);
    expect(names('clinepass')).toEqual(['Cline / ClinePass']);
    expect(names('OPEN router')).toEqual(['OpenRouter']);
    expect(names('chatgpt/codex')).toEqual(['ChatGPT / Codex']);
    expect(names('command-goat')).toEqual(['Command Code']);
  });

  it.each([
    ['nano gpt', 'nanogpt'],
    ['nano-gpt.com', 'nanogpt'],
    ['NOVITA AI', 'novita'],
    ['novita.ai', 'novita'],
    ['Venice AI', 'venice'],
    ['venice.ai', 'venice'],
    ['AI ML API', 'aimlapi'],
    ['AI/ML', 'aimlapi'],
    ['aimlapi.com', 'aimlapi'],
    ['vercel', 'vercel-ai-gateway'],
    ['ai gateway', 'vercel-ai-gateway'],
    ['ai-gateway.vercel.sh', 'vercel-ai-gateway'],
  ])('finds the API platform alias %s', (query, id) => {
    expect(matchProviders(connectable, query).map((p) => p.id)).toEqual([id]);
  });

  it('returns nothing for an unknown provider', () => {
    expect(names('no-such-provider')).toEqual([]);
  });
});
