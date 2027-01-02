export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { WebView } from 'react-native-webview';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type LoginPageOptions, type LoginPagePayload, type LoginPageStatus } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { useTheme } from '@/src/providers/theme-provider';
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Field,
  Label,
  Row,
  SkeletonCard,
  Subtitle,
  radius,
  space,
  type,
  weight,
  useToast,
} from '@/src/components/ui';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';

const TITLE_MAX = 40;
const PREVIEW_HEIGHT = 560;
const MESSAGE_MAX = 60;
const PHONE_MAX = 20;
const PHONE_PATTERN = /^\+?[0-9 ]{6,20}$/;
const ACCENTS = ['#2563eb', '#0f766e', '#f25c05', '#dc2626', '#7c3aed', '#c6f432'];

/**
 * Habillage de la page de connexion du hotspot. Le serveur rend la page,
 * la fait télécharger par le routeur et sait revenir à la page d'origine :
 * l'écran ne fait que choisir et montrer.
 */
export default function LoginTemplatesScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();

  const query = useQuery({
    queryKey: ['login-page', routerId],
    queryFn: () => api.loginPage.status(routerId),
    enabled: Boolean(routerId),
  });

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('loginTemplates.title')} back />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}
      >
        <Subtitle>{t('loginTemplates.intro')}</Subtitle>
        {query.isPending ? (
          <SkeletonCard lines={4} />
        ) : query.isError ? (
          <ErrorState message={describeError(query.error).message} onRetry={() => void query.refetch()} />
        ) : (
          <LoginTemplatesEditor routerId={routerId} status={query.data} />
        )}
      </ScrollView>
      <BottomNav active="index" />
    </View>
  );
}

function LoginTemplatesEditor({ routerId, status }: { routerId: string; status: LoginPageStatus }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [template, setTemplate] = useState(status.current?.template ?? status.templates[0].id);
  const [title, setTitle] = useState(status.current?.title ?? '');
  // L'aperçu suit le nom une fois la saisie terminée, pas à chaque frappe.
  const [previewTitle, setPreviewTitle] = useState(title);
  const [options, setOptions] = useState<LoginPageOptions>(status.current?.options ?? {});
  // Comme le nom, les textes ne partent vers l'aperçu qu'une fois saisis.
  const [previewOptions, setPreviewOptions] = useState(options);
  const customizable = status.templates.find((item) => item.id === template)?.customizable ?? false;
  const choose = (patch: LoginPageOptions) => {
    const next = { ...options, ...patch };
    setOptions(next);
    setPreviewOptions(next);
  };
  const [confirm, setConfirm] = useState<'publish' | 'restore' | null>(null);

  // Un champ vide ou un numéro incomplet laisse la valeur automatique.
  const payload = (name: string, custom: LoginPageOptions): LoginPagePayload => {
    const title = name.trim();
    const message = custom.message?.trim();
    const phone = custom.phone?.trim();
    return {
      template,
      ...(title ? { title } : {}),
      ...(customizable
        ? {
            ...(message ? { message } : {}),
            ...(phone && PHONE_PATTERN.test(phone) ? { phone } : {}),
            ...(custom.color ? { color: custom.color } : {}),
            ...(custom.showPlans === false ? { showPlans: false } : {}),
            ...(custom.showAccount === false ? { showAccount: false } : {}),
          }
        : {}),
    };
  };

  const preview = useQuery({
    queryKey: ['login-page-preview', routerId, payload(previewTitle, previewOptions)],
    queryFn: () => api.loginPage.preview(routerId, payload(previewTitle, previewOptions)),
    placeholderData: keepPreviousData,
  });

  const done = async (message: string) => {
    setConfirm(null);
    toast.success(message);
    await qc.invalidateQueries({ queryKey: ['login-page', routerId] });
  };
  const failed = (e: unknown) => {
    setConfirm(null);
    toast.error(describeError(e).message);
  };
  const publish = useMutation({
    mutationFn: () => api.loginPage.deploy(routerId, payload(title, options)),
    onSuccess: () => done(t('loginTemplates.published')),
    onError: failed,
  });
  const restore = useMutation({
    mutationFn: () => api.loginPage.restore(routerId),
    onSuccess: () => done(t('loginTemplates.restored')),
    onError: failed,
  });

  return (
    <>
      {status.outdated ? <Banner tone="warning">{t('loginTemplates.outdated')}</Banner> : null}

      <Card style={{ gap: space.md }}>
        <Field
          label={t('loginTemplates.nameLabel')}
          value={title}
          onChangeText={setTitle}
          onEndEditing={() => setPreviewTitle(title)}
          maxLength={TITLE_MAX}
          placeholder={status.autoTitle}
          hint={t('loginTemplates.nameHint')}
        />
        <View style={{ gap: space.sm }}>
          <Label>{t('loginTemplates.templates')}</Label>
          <Row style={{ flexWrap: 'wrap', justifyContent: 'flex-start', gap: space.sm }}>
            {status.templates.map((item) => {
              const active = item.id === template;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => setTemplate(item.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={item.label}
                  style={{
                    minHeight: 44,
                    justifyContent: 'center',
                    paddingHorizontal: space.lg,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderColor: active ? theme.primary : theme.border,
                    backgroundColor: active ? theme.primary : 'transparent',
                  }}
                >
                  <Text
                    style={{
                      color: active ? theme.onStrong : theme.text,
                      fontSize: type.body,
                      fontWeight: weight.heavy,
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </Row>
        </View>
      </Card>

      {customizable ? (
        <Card style={{ gap: space.md }}>
          <Label>{t('loginTemplates.customize')}</Label>
          <Field
            label={t('loginTemplates.messageLabel')}
            value={options.message ?? ''}
            onChangeText={(message) => setOptions({ ...options, message })}
            onEndEditing={() => setPreviewOptions(options)}
            maxLength={MESSAGE_MAX}
            placeholder={t('loginTemplates.auto')}
          />
          <Field
            label={t('loginTemplates.phoneLabel')}
            value={options.phone ?? ''}
            onChangeText={(phone) => setOptions({ ...options, phone })}
            onEndEditing={() => setPreviewOptions(options)}
            maxLength={PHONE_MAX}
            keyboardType="phone-pad"
            hint={t('loginTemplates.phoneHint')}
          />
          <View style={{ gap: space.sm }}>
            <Label>{t('loginTemplates.colorLabel')}</Label>
            <Row style={{ flexWrap: 'wrap', justifyContent: 'flex-start', gap: space.sm }}>
              {[undefined, ...ACCENTS].map((color) => (
                <Pressable
                  key={color ?? 'auto'}
                  onPress={() => choose({ color })}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: options.color === color }}
                  accessibilityLabel={color ?? t('loginTemplates.auto')}
                  style={{
                    width: color ? 44 : undefined,
                    height: 44,
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingHorizontal: color ? 0 : space.lg,
                    borderRadius: radius.pill,
                    borderWidth: options.color === color ? 3 : 1,
                    borderColor: options.color === color ? theme.text : theme.border,
                    backgroundColor: color ?? 'transparent',
                  }}
                >
                  {color ? null : (
                    <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.heavy }}>
                      {t('loginTemplates.auto')}
                    </Text>
                  )}
                </Pressable>
              ))}
            </Row>
          </View>
          {(['showPlans', 'showAccount'] as const).map((key) => (
            <Row key={key} style={{ gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <Label>{t(`loginTemplates.${key}`)}</Label>
              </View>
              <Switch
                value={options[key] !== false}
                onValueChange={(value) => choose({ [key]: value })}
                trackColor={{ true: theme.primary, false: theme.border }}
                accessibilityLabel={t(`loginTemplates.${key}`)}
              />
            </Row>
          ))}
        </Card>
      ) : null}

      <Card style={{ gap: space.sm }}>
        <Row style={{ gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Label>{t('loginTemplates.preview')}</Label>
          </View>
          {status.current?.template === template ? (
            <Badge label={t('loginTemplates.inService')} tone="success" />
          ) : null}
        </Row>
        {preview.isError ? (
          <Banner>{describeError(preview.error).message}</Banner>
        ) : (
          // L'aperçu se regarde : ses boutons ne doivent ni soumettre ni ouvrir le portail.
          <View
            pointerEvents="none"
            style={{ height: PREVIEW_HEIGHT, borderRadius: radius.md, overflow: 'hidden' }}
          >
            {preview.data ? <WebView source={{ html: preview.data }} scrollEnabled={false} /> : null}
          </View>
        )}
        <Subtitle>{status.payButton ? t('loginTemplates.payOn') : t('loginTemplates.payOff')}</Subtitle>
      </Card>

      <Button title={t('loginTemplates.publish')} onPress={() => setConfirm('publish')} />
      {status.current ? (
        <Button title={t('loginTemplates.restore')} variant="ghost" onPress={() => setConfirm('restore')} />
      ) : null}

      <ConfirmDialog
        visible={confirm === 'publish'}
        icon="cloud-upload-outline"
        tone="primary"
        title={t('loginTemplates.publishTitle')}
        message={t('loginTemplates.publishMessage')}
        confirmLabel={t('loginTemplates.publish')}
        cancelLabel={t('common.cancel')}
        busy={publish.isPending}
        onConfirm={() => publish.mutate()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        visible={confirm === 'restore'}
        icon="arrow-undo-outline"
        tone="primary"
        title={t('loginTemplates.restoreTitle')}
        message={t('loginTemplates.restoreMessage')}
        confirmLabel={t('loginTemplates.restore')}
        cancelLabel={t('common.cancel')}
        busy={restore.isPending}
        onConfirm={() => restore.mutate()}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}
