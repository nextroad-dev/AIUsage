import { fireEvent, render, screen } from '@testing-library/react-native';

import type { Meter, UsageSnapshot } from '@/core/types';
import type { AccountView } from '@/data/summary';
import { OverviewFilterBar, filterOverviewViews, searchOverviewViews } from '@/ui/overview-filter';

const NOW = new Date('2026-10-06T12:00:00Z');

const pct = (id: string, used: number): Meter => ({
  id,
  label: id,
  kind: { type: 'percent', used },
  scope: { type: 'overall' },
});

const amount = (used: number, limit: number): Meter => ({
  id: 'spend',
  label: 'Spend',
  kind: { type: 'amount', used, limit, unit: 'USD' },
  scope: { type: 'overall' },
});

const balance = (): Meter => ({
  id: 'credits',
  label: 'Credits',
  kind: { type: 'balance', value: 3, unit: 'USD' },
  scope: { type: 'overall' },
});

function makeView(
  providerId: string,
  over: Partial<AccountView> = {},
  meters: Meter[] = [pct('session', 10)],
): AccountView {
  const snapshot: UsageSnapshot = {
    providerId,
    accountId: `${providerId}-1`,
    fetchedAt: NOW.toISOString(),
    meters,
    status: { type: 'ok' },
  };
  return {
    account: {
      id: `${providerId}-1`,
      providerId,
      label: providerId,
      authMethod: 'apiKey',
      sortOrder: 0,
      createdAt: 1,
    },
    snapshot,
    health: {
      accountId: `${providerId}-1`,
      failures: 0,
      statusType: 'ok',
      lastSuccessAt: NOW.getTime(),
    },
    source: 'auto',
    ...over,
  };
}

describe('filterOverviewViews', () => {
  it('returns all views unchanged for the all filter', () => {
    const views = [makeView('codex'), makeView('relay')];
    expect(filterOverviewViews(views, 'all')).toBe(views);
  });

  it('finds auth problems, errors, busy meters and forecasts for attention', () => {
    const views = [
      makeView('codex'),
      makeView('a', {
        health: { accountId: 'a-1', failures: 0, statusType: 'authExpired' },
      }),
      makeView('b', {
        health: { accountId: 'b-1', failures: 1, statusType: 'error' },
      }),
      makeView('c', {
        health: { accountId: 'c-1', failures: 0, statusType: 'unsupported' },
      }),
      makeView('d', {}, [pct('session', 60)]),
      makeView('e', {}, [amount(6, 10)]),
      makeView('f', {}, [pct('session', 59)]),
      makeView('g', {}, [balance()]),
      makeView(
        'h',
        {
          forecasts: {
            session: { kind: 'measured', at: NOW.getTime() + 60_000 },
          },
        },
        [pct('session', 5)],
      ),
    ];
    expect(filterOverviewViews(views, 'attention').map((v) => v.account.providerId)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'h',
    ]);
  });

  it('separates subscriptions, platforms (including custom specs) and relays', () => {
    const legacy: AccountView = {
      ...makeView('claude'),
      source: 'legacy',
    };
    const legacySession: AccountView = {
      ...makeView('cursor'),
      account: {
        ...makeView('cursor').account,
        authMethod: 'webviewSession',
      },
    };
    const views = [
      makeView('codex'),
      makeView('zai'),
      makeView('deepseek'),
      makeView('custom-spec'),
      makeView('relay'),
      legacy,
      legacySession,
    ];
    expect(filterOverviewViews(views, 'subscriptions').map((v) => v.account.providerId)).toEqual([
      'codex',
      'zai',
      'claude',
      'cursor',
    ]);
    expect(filterOverviewViews(views, 'platforms').map((v) => v.account.providerId)).toEqual([
      'deepseek',
      'custom-spec',
    ]);
    expect(filterOverviewViews(views, 'relays').map((v) => v.account.providerId)).toEqual([
      'relay',
    ]);
  });
});

describe('OverviewFilterBar', () => {
  const views = [
    makeView('codex', {}, [pct('session', 20)]),
    makeView('deepseek'),
    makeView('relay'),
  ];

  it('shows only categories that have accounts plus All, with tab semantics', async () => {
    const onChange = jest.fn();
    await render(<OverviewFilterBar views={views} value="all" onChange={onChange} />);

    const all = screen.getByRole('tab', { name: 'All' });
    expect(all.props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByRole('tab', { name: 'Subscriptions' }).props.accessibilityState).toEqual({
      selected: false,
    });
    expect(screen.getByRole('tab', { name: 'Open platforms' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Relays' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Needs attention' })).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: 'Relays' }));
    expect(onChange).toHaveBeenCalledWith('relays');
  });

  it('adds the attention chip only when something needs attention', async () => {
    const calm = await render(<OverviewFilterBar views={views} value="all" onChange={jest.fn()} />);
    expect(screen.queryByRole('tab', { name: 'Needs attention' })).toBeNull();
    await calm.unmount();

    const busy = [...views, makeView('zai', {}, [pct('session', 75)])];
    await render(<OverviewFilterBar views={busy} value="attention" onChange={jest.fn()} />);
    expect(screen.getByRole('tab', { name: 'Needs attention' }).props.accessibilityState).toEqual({
      selected: true,
    });
  });

  it('hides categories with no matching accounts and ignores taps on the selected tab', async () => {
    const onChange = jest.fn();
    const only = [makeView('codex'), makeView('relay')];
    await render(<OverviewFilterBar views={only} value="relays" onChange={onChange} />);

    expect(screen.getByRole('tab', { name: 'All' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Subscriptions' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Relays' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Open platforms' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Needs attention' })).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: 'Relays' }));
    expect(onChange).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('tab', { name: 'Subscriptions' }));
    expect(onChange).toHaveBeenCalledWith('subscriptions');
  });
});

describe('searchOverviewViews', () => {
  it('preserves order, composes with category filtering and handles empty and unknown metadata', () => {
    const work = makeView('codex', { favorite: true });
    work.account.label = 'Work account';
    const home = makeView('relay');
    const unknown = makeView('future-provider');
    const views = [work, home, unknown];
    expect(searchOverviewViews(views, '   ')).toBe(views);
    expect(searchOverviewViews(views, 'work')).toEqual([work]);
    expect(searchOverviewViews(views, 'CHATGPT PLUS')).toEqual([work]);
    expect(searchOverviewViews(views, 'future-provider')).toEqual([unknown]);
    expect(searchOverviewViews(filterOverviewViews(views, 'favorites'), 'relay')).toEqual([]);
  });

  it('matches the displayed provider translation and metadata aliases without a fixed service list', () => {
    const account = makeView('future-service', {
      meta: {
        id: 'future-service',
        name: 'Future Service',
        aliases: ['New Alias'],
        automation: 'spec',
        auth: ['apiKey'],
      },
    });
    expect(searchOverviewViews([account], 'New Alias')).toEqual([account]);
    expect(searchOverviewViews([account], '未来', () => '未来服务')).toEqual([account]);
  });
});
