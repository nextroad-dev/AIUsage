import { useQuery } from '@tanstack/react-query';
import { View } from 'react-native';
import Svg, { Line, Circle } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { formatAmount, formatDate } from '@/core/format';
import type { Meter } from '@/core/types';
import { useServices } from '@/data/hooks';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';

export function MeterHistory({ accountId, meter }: { accountId: string; meter: Meter }) {
  const services = useServices().data;
  const theme = useTheme();
  const t = useT();
  const history = useQuery({
    queryKey: ['views', 'meterHistory', accountId, meter.id, meter.scope, meter.resetsAt],
    queryFn: () => services!.repos.snapshots.meterHistory(accountId, meter),
    enabled: !!services,
  });
  const points = history.data ?? [];
  const unit = meter.kind.type === 'percent' ? '%' : meter.kind.unit;
  if (history.isLoading) return null;
  if (points.length < 2) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        {t('Not enough readings to show a trend.')}
      </ThemedText>
    );
  }

  const first = points[0];
  const last = points[points.length - 1];
  const min = Math.min(...points.map((p) => p.value));
  const max = Math.max(...points.map((p) => p.value));
  const x = (at: number) => 4 + ((at - first.at) / Math.max(1, last.at - first.at)) * 292;
  const y = (value: number) => 76 - ((value - min) / (max - min || 1)) * 68;
  const accessible = points
    .map((p) =>
      t('Reading {date}: {value}', {
        date: new Date(p.at).toLocaleString(),
        value: formatAmount(p.value, unit),
      }),
    )
    .join('. ');

  return (
    <View style={{ gap: 4 }}>
      <ThemedText type="smallBold">{t('Usage history')}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {meter.resetsAt
          ? t('Reset date: {date}', { date: formatDate(Date.parse(meter.resetsAt)) })
          : t('Last 35 days')}
      </ThemedText>
      <View accessible accessibilityLabel={accessible}>
        <Svg viewBox="0 0 300 80" width="100%" height={80}>
          {points
            .slice(1)
            .map((point, i) =>
              point.at - points[i].at <= 6 * 3_600_000 ? (
                <Line
                  key={i}
                  x1={x(points[i].at)}
                  y1={y(points[i].value)}
                  x2={x(point.at)}
                  y2={y(point.value)}
                  stroke={theme.primary}
                  strokeWidth={2}
                />
              ) : null,
            )}
          {points.map((point, i) => (
            <Circle key={i} cx={x(point.at)} cy={y(point.value)} r={2} fill={theme.primary} />
          ))}
        </Svg>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {new Date(first.at).toLocaleString()} – {new Date(last.at).toLocaleString()}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {formatAmount(min, unit)} – {formatAmount(max, unit)}
      </ThemedText>
    </View>
  );
}
