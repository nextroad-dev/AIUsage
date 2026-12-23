import { groupProviders } from '@/providers/groups';
import { isConnectableProvider, providers } from '@/providers/registry';
import { matchProviders } from '@/providers/search';

const connectable = providers.filter(isConnectableProvider);

describe('add-account groups', () => {
  it('places every connectable provider in a named group, in order', () => {
    const groups = groupProviders(connectable);
    expect(groups.map((g) => g.key)).toEqual(['subscriptions', 'platforms', 'relays', 'custom']);
    expect(groups.flatMap((g) => g.providers)).toHaveLength(connectable.length);
    expect(groups[0].providers[0].id).toBe('codex');
    expect(groups[1].providers.map((p) => p.id)).toEqual(
      expect.arrayContaining([
        'deepseek',
        'siliconflow',
        '302-ai',
        'nanogpt',
        'novita',
        'venice',
        'aimlapi',
        'vercel-ai-gateway',
      ]),
    );
    expect(groups[3].providers.map((p) => p.id)).toEqual(['custom-spec']);
  });

  it('keeps all five new API balances out of subscription quotas', () => {
    const ids = ['nanogpt', 'novita', 'venice', 'aimlapi', 'vercel-ai-gateway'];
    for (const id of ids) {
      const groups = groupProviders(connectable.filter((p) => p.id === id));
      expect(groups.map((g) => g.key)).toEqual(['platforms']);
      expect(groups[0].providers.map((p) => p.id)).toEqual([id]);
    }
  });

  it('keeps only the groups with matches when searching, and never hides an unknown provider', () => {
    expect(groupProviders(matchProviders(connectable, 'open platform')).map((g) => g.key)).toEqual([
      'platforms',
    ]);
    const stray = { ...connectable[0], id: 'brand-new' };
    expect(groupProviders([stray]).map((g) => g.key)).toEqual(['other']);
  });
});
