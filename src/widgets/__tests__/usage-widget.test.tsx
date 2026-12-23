import { render, screen } from '@testing-library/react-native';
import type { WidgetEnvironment } from 'expo-widgets';
import type { ReactNode } from 'react';

import UsageWidget, { type UsageWidgetProps } from '@/widgets/usage-widget';

// Exercise the isolated widget layout without requiring SwiftUI or a WidgetKit extension.
jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const { Text, View } = jest.requireActual('react-native');
  return {
    Gauge: ({
      currentValueLabel,
      children,
    }: {
      currentValueLabel: ReactNode;
      children: ReactNode;
    }) => React.createElement(View, null, currentValueLabel, children),
    HStack: View,
    Spacer: View,
    Text,
    VStack: View,
  };
});

jest.mock('@expo/ui/swift-ui/modifiers', () => {
  const modifier = () => ({});
  return {
    font: modifier,
    foregroundStyle: modifier,
    frame: modifier,
    gaugeStyle: modifier,
    lineLimit: modifier,
    monospacedDigit: modifier,
    padding: modifier,
    tint: modifier,
    widgetURL: modifier,
  };
});

jest.mock('expo-widgets', () => ({
  createWidget: (_name: string, component: string) => {
    // Expo's Babel plugin serializes 'widget' functions. Evaluate that trusted layout in a fresh
    // scope just like WidgetKit, supplying only SwiftUI primitives and the JSX runtime.
    const { runInNewContext } = jest.requireActual('node:vm');
    const { jsx, jsxs } = jest.requireActual('react/jsx-runtime');
    return runInNewContext(`(${component})`, {
      ...jest.requireMock('@expo/ui/swift-ui'),
      ...jest.requireMock('@expo/ui/swift-ui/modifiers'),
      _jsx: jsx,
      _jsxs: jsxs,
    });
  },
}));

const NOW = Date.parse('2026-10-06T12:00:00Z');
const legacyProps: UsageWidgetProps = {
  emptyText: 'Open AI Usage to add an account.',
  resetsLabel: 'Resets',
  dueLabel: 'Due',
  accounts: [
    { name: 'account', meters: [{ label: 'Weekly', short: 'Week', used: 0.9, due: true }] },
  ],
};

const renderWidget = (props: UsageWidgetProps, family: WidgetEnvironment['widgetFamily']) => {
  const layout = UsageWidget as unknown as (
    props: UsageWidgetProps,
    environment: WidgetEnvironment,
  ) => ReactNode;
  return render(
    <>{layout(props, { date: new Date(NOW), widgetFamily: family, configuration: undefined })}</>,
  );
};

describe('UsageWidget layouts', () => {
  it.each<WidgetEnvironment['widgetFamily']>([
    'systemSmall',
    'systemMedium',
    'accessoryRectangular',
    'accessoryInline',
    'accessoryCircular',
  ])('keeps old stored props without observation fields working in %s', async (family) => {
    await renderWidget(legacyProps, family);
    expect(screen.getByText(/90%/)).toBeTruthy();
    expect(screen.queryByText(/Read /)).toBeNull();
    expect(screen.queryByText('Old data')).toBeNull();
    expect(screen.queryByText('!')).toBeNull();
  });

  it.each<WidgetEnvironment['widgetFamily']>([
    'systemSmall',
    'systemMedium',
    'accessoryRectangular',
    'accessoryInline',
  ])('shows the real read time for a fresh sample in %s', async (family) => {
    const props: UsageWidgetProps = {
      ...legacyProps,
      accounts: [
        {
          ...legacyProps.accounts[0],
          observedAt: NOW,
          freshness: 'fresh',
          lastReadText: 'Read 10/6 12:00',
        },
      ],
    };
    await renderWidget(props, family);
    expect(screen.getByText(/Read 10\/6 12:00/)).toBeTruthy();
    expect(screen.getByText(/90%/)).toBeTruthy();
  });

  it.each<WidgetEnvironment['widgetFamily']>([
    'systemSmall',
    'systemMedium',
    'accessoryRectangular',
    'accessoryInline',
  ])('shows an old-data warning without replacing cached readings in %s', async (family) => {
    const props: UsageWidgetProps = {
      ...legacyProps,
      accounts: [
        {
          ...legacyProps.accounts[0],
          observedAt: NOW - 7 * 3_600_000,
          freshness: 'stale',
          lastReadText: 'Read 10/6 05:00',
          freshnessText: 'Old data',
        },
      ],
    };
    await renderWidget(props, family);
    expect(screen.getByText(/Old data/)).toBeTruthy();
    expect(screen.getByText(/90%/)).toBeTruthy();
    expect(screen.queryByText('0%')).toBeNull();
  });

  it('keeps due and failed-read labels together on the home screen', async () => {
    await renderWidget(
      {
        ...legacyProps,
        accounts: [
          {
            ...legacyProps.accounts[0],
            observedAt: NOW - 3_600_000,
            freshness: 'failed',
            lastReadText: 'Read 10/6 11:00',
            freshnessText: 'Refresh failed',
          },
        ],
      },
      'systemSmall',
    );
    expect(screen.getByText('Due')).toBeTruthy();
    expect(screen.getByText('Refresh failed')).toBeTruthy();
    expect(screen.getByText('90%')).toBeTruthy();
  });

  it('uses a small warning mark in a stale circular widget, keeping its percentage', async () => {
    await renderWidget(
      {
        ...legacyProps,
        accounts: [
          { ...legacyProps.accounts[0], freshness: 'failed', freshnessText: 'Refresh failed' },
        ],
      },
      'accessoryCircular',
    );
    expect(screen.getByText('!')).toBeTruthy();
    expect(screen.getByText('90%')).toBeTruthy();
    expect(screen.queryByText('Refresh failed')).toBeNull();
  });
});
