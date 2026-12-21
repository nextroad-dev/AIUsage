import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Band } from '@/components/section';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { runSpec } from '@/core/spec-engine';
import type { Credential, FetchContext } from '@/core/types';
import { keys, useServices } from '@/data/hooks';
import { newId } from '@/data/services';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import {
  CUSTOM_SPEC_ID,
  CUSTOM_SPEC_TEMPLATES,
  deleteCustomSpec,
  parseCustomSpecJson,
  setCustomSpec,
  type CustomSpecTemplate,
} from '@/providers/custom-spec';
import { classifyError, type ValidationResult } from '@/providers/service';
import { Button, Field, Segmented } from '@/ui/controls';
import { haptics } from '@/ui/haptics';
import { enterFade, exitFade, layoutShift } from '@/ui/motion';
import { SpecJsonField } from '@/ui/spec-json-field';

const UNSUPPORTED_MESSAGE =
  'The key was accepted but the response was not recognized. The service may have changed, or this key type has no usage data.';

/** One validation request with the entered key and the about-to-be-saved spec. */
async function checkSpec(spec: FetchContext['customSpec'], key: string): Promise<ValidationResult> {
  if (!spec) {
    return {
      ok: false,
      kind: 'unsupported',
      message: 'Automatic collection is not available for this provider.',
    };
  }
  const cred: Credential = { type: 'apiKey', key };
  try {
    const snapshot = await runSpec(spec, 'validation', cred, {
      fetch: (...args) => fetch(...args),
      now: () => new Date(),
      customSpec: spec,
    });
    if (snapshot.status.type === 'unsupported') {
      return { ok: false, kind: 'unsupported', message: UNSUPPORTED_MESSAGE };
    }
    return { ok: true, snapshot };
  } catch (e) {
    const classified = classifyError(e);
    return { ok: false, kind: classified.kind, message: classified.message };
  }
}

/**
 * Add a service described by a JSON HTTP spec: pick a starter template, edit the URL and field
 * paths, then check the key against the endpoint before saving the account and its spec locally.
 */
export default function AddCustomSpecScreen() {
  const router = useRouter();
  const services = useServices().data;
  const qc = useQueryClient();
  const theme = useTheme();
  const t = useT();
  const [templateId, setTemplateId] = useState<CustomSpecTemplate['id']>(
    CUSTOM_SPEC_TEMPLATES[0].id,
  );
  const [specText, setSpecText] = useState(CUSTOM_SPEC_TEMPLATES[0].json);
  const [name, setName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [result, setResult] = useState<ValidationResult | null>(null);
  const [saveError, setSaveError] = useState<string>();

  const activeTemplate = CUSTOM_SPEC_TEMPLATES.find((template) => template.id === templateId);
  const parsed = specText.trim() ? parseCustomSpecJson(specText) : undefined;
  const specError = parsed && !parsed.ok ? parsed.error : undefined;

  const inputsChanged = () => {
    setResult(null);
    setSaveError(undefined);
  };

  const pickTemplate = (next: CustomSpecTemplate['id']) => {
    if (next === templateId) return;
    const template = CUSTOM_SPEC_TEMPLATES.find((item) => item.id === next);
    if (!template) return;
    setTemplateId(next);
    setSpecText(template.json);
    inputsChanged();
  };

  const add = async () => {
    if (!services || savingRef.current) return;
    setResult(null);
    setSaveError(undefined);
    const parsedSpec = parseCustomSpecJson(specText);
    if (!parsedSpec.ok) {
      haptics.error();
      return;
    }
    const key = apiKey.trim();
    if (!key) {
      haptics.error();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    let added = false;
    let id = '';
    try {
      const validation = await checkSpec(parsedSpec.spec, key);
      setResult(validation);
      if (!validation.ok) {
        haptics.error();
        return;
      }

      id = newId();
      await services.accounts.add(
        {
          id,
          providerId: CUSTOM_SPEC_ID,
          label: name.trim() || parsedSpec.defaultName || t('Custom API'),
          authMethod: 'apiKey',
          createdAt: Date.now(),
        },
        { type: 'apiKey', key },
      );
      added = true;
      await setCustomSpec(services.repos, id, parsedSpec.spec);
      await services.repos.snapshots.save({
        ...validation.snapshot,
        accountId: id,
        providerId: CUSTOM_SPEC_ID,
      });
      await services.repos.health.recordSuccess(id, Date.now());
      await qc.invalidateQueries({ queryKey: keys.views });
      haptics.success();
      router.dismissAll();
    } catch {
      // A half-saved account or orphaned spec would linger and be duplicated by a retry.
      if (added) {
        await deleteCustomSpec(services.repos, id).catch(() => undefined);
        await services.accounts.remove(id).catch(() => undefined);
      }
      setSaveError(t('Could not save the account. Please try again.'));
      haptics.error();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const canAdd = !!specText.trim() && !!apiKey.trim() && !saving && !!services;

  return (
    <Screen safeTop={false}>
      <Band>
        <ThemedText type="small" themeColor="textSecondary">
          {t(
            'Send an API key to your own JSON endpoint and map its response to usage meters. No code runs; only the URLs in the spec are requested.',
          )}
        </ThemedText>
      </Band>

      <View style={{ gap: Spacing.two }}>
        <Segmented
          label={t('Template')}
          options={CUSTOM_SPEC_TEMPLATES.map((template) => ({
            value: template.id,
            label: t(template.title),
          }))}
          value={templateId}
          onChange={pickTemplate}
        />
        {activeTemplate ? (
          <ThemedText type="small" themeColor="textSecondary">
            {t(activeTemplate.description)}
          </ThemedText>
        ) : null}
      </View>

      <Field
        label={t('Name')}
        value={name}
        onChangeText={(v) => {
          setName(v);
          inputsChanged();
        }}
        placeholder={parsed?.ok ? parsed.defaultName : undefined}
        autoCapitalize="sentences"
        editable={!saving}
      />
      <Field
        label={t('API key')}
        value={apiKey}
        onChangeText={(v) => {
          setApiKey(v);
          inputsChanged();
        }}
        placeholder="sk-…"
        secureTextEntry
        textContentType="password"
        editable={!saving}
        hint={t('Stored in the device Keychain. Prefer a read-only key.')}
      />
      <SpecJsonField
        label={t('Spec JSON')}
        value={specText}
        onChangeText={(v) => {
          setSpecText(v);
          inputsChanged();
        }}
        error={specError}
        editable={!saving}
      />

      {result && !result.ok ? (
        <Band entering={enterFade} exiting={exitFade} layout={layoutShift}>
          <ThemedText type="smallBold" style={{ color: theme.bad }}>
            {t('Could not add this account')}
          </ThemedText>
          <ThemedText type="small">{t(result.message)}</ThemedText>
        </Band>
      ) : null}

      {saveError ? (
        <Animated.View entering={enterFade} exiting={exitFade}>
          <ThemedText type="small" style={{ color: theme.bad }}>
            {saveError}
          </ThemedText>
        </Animated.View>
      ) : null}

      <Button title={t('Check and add')} onPress={add} loading={saving} disabled={!canAdd} />
    </Screen>
  );
}
