import { useRouter } from 'expo-router';

import { Screen } from '@/components/screen';
import { Section } from '@/components/section';
import { ThemedText } from '@/components/themed-text';
import { useAccountActions, useAccountViews } from '@/data/hooks';
import { useT } from '@/i18n';
import { AccountOrderList } from '@/ui/account-order-list';
import { Button } from '@/ui/controls';

export default function AccountsSettingsScreen() {
  const router = useRouter();
  const t = useT();
  const accounts = useAccountViews();
  const actions = useAccountActions();
  const views = accounts.data ?? [];
  const pausedIds = new Set(views.filter((v) => v.paused).map((v) => v.account.id));

  return (
    <Screen safeTop={false}>
      <Section>
        {accounts.isLoading && !accounts.data ? null : views.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">
            {t('No accounts yet')}
          </ThemedText>
        ) : (
          <AccountOrderList
            views={views}
            pausedIds={pausedIds}
            onOpen={(id) => router.push(`/account/${id}`)}
            onMove={(ids) => void actions.reorder(ids)}
            onTogglePause={(id, paused) => void actions.setPaused(id, paused)}
          />
        )}
        <Button title={t('Add account')} onPress={() => router.push('/add')} />
      </Section>
    </Screen>
  );
}
