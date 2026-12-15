export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { ScrollView, Share, Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  api,
  getApiBaseUrl,
  type MerchantAccount,
  type Plan,
  type RouterItem,
} from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { formatNumber } from '@/src/lib/format';
import { useAuth } from '@/src/providers/auth-provider';
import { useTheme } from '@/src/providers/theme-provider';
import {
  AuroraCard,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  FadeIn,
  Field,
  IconChip,
  Label,
  Row,
  SectionTitle,
  SkeletonCard,
  Subtitle,
  Title,
  space,
  type,
  weight,
  useToast,
} from '@/src/components/ui';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_MIN = 8;

/**
 * Vente de tickets en ligne : l'acheteur paie en Mobile Money sur le compte
 * Jeko de l'opérateur, le serveur livre le ticket. L'écran ne décide rien :
 * droits, clés et portails sont tenus par l'API.
 */
export default function OnlineSalesScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const navHeight = useBottomNavHeight();
  const { entitlement, me } = useAuth();

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('onlineSales.title')} back />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}
      >
        {entitlement.onlineTicketSales ? (
          <>
            <MerchantAccountSection isOwner={me?.user.role === 'OWNER'} />
            <PortalsSection />
          </>
        ) : (
          <>
            <FadeIn>
              <AuroraCard style={{ gap: space.md }}>
                <IconChip name="phone-portrait-outline" color={theme.onStrong} size="lg" outlined />
                <Text style={{ color: theme.onStrong, fontSize: type.h2, fontWeight: weight.heavy }}>
                  {t('onlineSales.lockedTitle')}
                </Text>
                <Text style={{ color: theme.onStrong, opacity: 0.85, fontSize: type.body, lineHeight: 20 }}>
                  {t('onlineSales.lockedBody')}
                </Text>
              </AuroraCard>
            </FadeIn>
            <Button title={t('onlineSales.seePlans')} variant="gold" onPress={() => router.push('/pro')} />
          </>
        )}
      </ScrollView>
      <BottomNav active="index" />
    </View>
  );
}

function MerchantAccountSection({ isOwner }: { isOwner: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Les clés d'encaissement sont réservées au propriétaire : un admin n'interroge pas la route.
  const query = useQuery({
    queryKey: ['merchant-account'],
    queryFn: () => api.merchantAccount.get(),
    enabled: isOwner,
  });

  const test = useMutation({
    mutationFn: () => api.merchantAccount.test(),
    onSuccess: () => toast.success(t('onlineSales.testOk')),
    onError: (e) => toast.error(describeError(e).message),
  });
  const remove = useMutation({
    mutationFn: () => api.merchantAccount.remove(),
    onSuccess: async () => {
      setConfirmRemove(false);
      toast.success(t('onlineSales.accountRemoved'));
      await qc.invalidateQueries({ queryKey: ['merchant-account'] });
    },
    onError: (e) => {
      setConfirmRemove(false);
      toast.error(describeError(e).message);
    },
  });

  if (!isOwner) {
    return (
      <View style={{ gap: space.sm }}>
        <SectionTitle>{t('onlineSales.accountSection')}</SectionTitle>
        <Banner tone="warning">{t('onlineSales.ownerOnly')}</Banner>
      </View>
    );
  }

  const account = query.data ?? null;

  return (
    <View style={{ gap: space.sm }}>
      <SectionTitle>{t('onlineSales.accountSection')}</SectionTitle>
      {query.isPending ? (
        <SkeletonCard lines={3} />
      ) : query.isError ? (
        <ErrorState message={describeError(query.error).message} onRetry={() => void query.refetch()} />
      ) : account && !editing ? (
        <Card style={{ gap: space.md }}>
          <View>
            <Label>{t('onlineSales.storeId')}</Label>
            <Text selectable style={{ fontSize: type.body }}>
              {account.storeId}
            </Text>
          </View>
          <WebhookUrl account={account} />
          <Button
            title={t('onlineSales.test')}
            variant="ghost"
            loading={test.isPending}
            onPress={() => test.mutate()}
          />
          <Row style={{ gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button title={t('onlineSales.replaceKeys')} variant="ghost" onPress={() => setEditing(true)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title={t('common.delete')} variant="danger" onPress={() => setConfirmRemove(true)} />
            </View>
          </Row>
        </Card>
      ) : (
        <MerchantAccountForm
          initialStoreId={account?.storeId ?? ''}
          onCancel={account ? () => setEditing(false) : undefined}
          onSaved={() => setEditing(false)}
        />
      )}
      <ConfirmDialog
        visible={confirmRemove}
        icon="trash-outline"
        title={t('onlineSales.removeTitle')}
        message={t('onlineSales.removeMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={() => setConfirmRemove(false)}
      />
    </View>
  );
}

function WebhookUrl({ account }: { account: MerchantAccount }) {
  const { t } = useTranslation();
  const toast = useToast();
  // `webhookPath` commence déjà par /api : on le rattache à l'origine du serveur.
  const url = `${getApiBaseUrl().replace(/\/api\/?$/, '')}${account.webhookPath}`;
  return (
    <View style={{ gap: space.xs }}>
      <Label>{t('onlineSales.webhookUrl')}</Label>
      <Text selectable style={{ fontSize: type.caption }}>
        {url}
      </Text>
      <Subtitle>{t('onlineSales.webhookHint')}</Subtitle>
      <Button
        title={t('common.copy')}
        variant="ghost"
        onPress={() => {
          void Clipboard.setStringAsync(url);
          toast.success(t('onlineSales.copied'));
        }}
      />
    </View>
  );
}

function MerchantAccountForm({
  initialStoreId,
  onCancel,
  onSaved,
}: {
  initialStoreId: string;
  onCancel?: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const qc = useQueryClient();
  const toast = useToast();
  const [storeId, setStoreId] = useState(initialStoreId);
  const [apiKeyId, setApiKeyId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  const tooShort = (value: string) =>
    value.trim().length < SECRET_MIN ? t('onlineSales.secretMin', { min: SECRET_MIN }) : null;
  const errors = {
    storeId: UUID_REGEX.test(storeId.trim()) ? null : t('onlineSales.storeIdInvalid'),
    apiKeyId: tooShort(apiKeyId),
    apiKey: tooShort(apiKey),
    webhookSecret: tooShort(webhookSecret),
  };
  const valid = Object.values(errors).every((e) => e === null);
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : null);

  const save = useMutation({
    mutationFn: () =>
      api.merchantAccount.save({
        provider: 'JEKO',
        storeId: storeId.trim(),
        apiKeyId: apiKeyId.trim(),
        apiKey: apiKey.trim(),
        webhookSecret: webhookSecret.trim(),
      }),
    onSuccess: async () => {
      toast.success(t('onlineSales.accountSaved'));
      await qc.invalidateQueries({ queryKey: ['merchant-account'] });
      onSaved();
    },
    onError: (e) => toast.error(describeError(e).message),
  });

  function submit() {
    setSubmitted(true);
    if (valid) save.mutate();
  }

  return (
    <Card style={{ gap: space.md }}>
      <Title>{t('onlineSales.formTitle')}</Title>
      <Subtitle>{t('onlineSales.formIntro')}</Subtitle>
      <View style={{ gap: space.sm }}>
        <Button
          title={showGuide ? t('onlineSales.guideHide') : t('onlineSales.guideShow')}
          variant="ghost"
          onPress={() => setShowGuide((v) => !v)}
        />
        {showGuide ? (
          <View
            style={{
              gap: space.sm,
              padding: space.md,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.border,
            }}
          >
            <Text style={{ color: theme.text, fontSize: type.body, fontWeight: weight.heavy }}>
              {t('onlineSales.guideTitle')}
            </Text>
            {(['guideStep1', 'guideStep2', 'guideStep3', 'guideStep4', 'guideStep5'] as const).map((k) => (
              <Text key={k} selectable style={{ color: theme.textMuted, fontSize: type.caption, lineHeight: 18 }}>
                {t(`onlineSales.${k}`)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
      <Field
        label={t('onlineSales.storeId')}
        value={storeId}
        onChangeText={setStoreId}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
        error={shown('storeId')}
      />
      <Field
        label={t('onlineSales.apiKeyId')}
        value={apiKeyId}
        onChangeText={setApiKeyId}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={500}
        error={shown('apiKeyId')}
      />
      <Field
        label={t('onlineSales.apiKey')}
        value={apiKey}
        onChangeText={setApiKey}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        maxLength={500}
        error={shown('apiKey')}
      />
      <Field
        label={t('onlineSales.webhookSecret')}
        value={webhookSecret}
        onChangeText={setWebhookSecret}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        maxLength={500}
        error={shown('webhookSecret')}
        hint={t('onlineSales.keysHint')}
      />
      <Button title={t('common.save')} loading={save.isPending} onPress={submit} />
      {onCancel ? <Button title={t('common.cancel')} variant="ghost" onPress={onCancel} /> : null}
    </Card>
  );
}

function PortalsSection() {
  const { t } = useTranslation();
  const routersQuery = useQuery({ queryKey: ['routers'], queryFn: () => api.routers.list() });

  return (
    <View style={{ gap: space.sm }}>
      <SectionTitle>{t('onlineSales.portalsSection')}</SectionTitle>
      <Subtitle>{t('onlineSales.portalsIntro')}</Subtitle>
      {routersQuery.isPending ? (
        <SkeletonCard lines={2} />
      ) : routersQuery.isError ? (
        <ErrorState
          message={describeError(routersQuery.error).message}
          onRetry={() => void routersQuery.refetch()}
        />
      ) : routersQuery.data.length === 0 ? (
        <Banner tone="warning">{t('onlineSales.noRouter')}</Banner>
      ) : (
        routersQuery.data.map((r) => <RouterPortalCard key={r.id} router={r} />)
      )}
    </View>
  );
}

function RouterPortalCard({ router }: { router: RouterItem }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const nav = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const queryKey = ['ticket-portal', router.id];

  const query = useQuery({ queryKey, queryFn: () => api.ticketPortal.status(router.id) });
  const toggle = useMutation({
    mutationFn: async (enable: boolean): Promise<void> => {
      if (enable) await api.ticketPortal.enable(router.id);
      else await api.ticketPortal.disable(router.id);
    },
    onError: (e) => toast.error(describeError(e).message),
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });

  const status = query.data;
  const url = status?.portalUrl ?? null;
  const name = router.alias ?? router.identity;

  return (
    <Card style={{ gap: space.md }}>
      <Row style={{ gap: space.md }}>
        <Text style={{ flex: 1, color: theme.text, fontSize: type.body, fontWeight: weight.heavy }}>
          {name}
        </Text>
        <Switch
          value={status?.enabled ?? false}
          disabled={!status || toggle.isPending}
          onValueChange={(next) => toggle.mutate(next)}
          trackColor={{ false: theme.border, true: theme.primary }}
          thumbColor={theme.onStrong}
          accessibilityLabel={t('onlineSales.portalToggle', { name })}
        />
      </Row>
      {query.isError ? <Banner>{describeError(query.error).message}</Banner> : null}
      {status?.enabled && !url ? <Banner tone="warning">{t('onlineSales.portalUnavailable')}</Banner> : null}
      {url ? (
        <>
          <View style={{ gap: space.xs }}>
            <Label>{t('onlineSales.portalLink')}</Label>
            <Text selectable style={{ color: theme.text, fontSize: type.caption }}>
              {url}
            </Text>
            <Subtitle>{t('onlineSales.portalLinkHint')}</Subtitle>
          </View>
          <Row style={{ gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button
                title={t('common.copy')}
                variant="ghost"
                onPress={() => {
                  void Clipboard.setStringAsync(url);
                  toast.success(t('onlineSales.copied'));
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title={t('common.share')}
                variant="ghost"
                onPress={() => void Share.share({ message: url })}
              />
            </View>
          </Row>
          <PortalPlans routerId={router.id} />
        </>
      ) : null}
      <Button
        title={t('onlineSales.loginPage')}
        variant="ghost"
        onPress={() => nav.push({ pathname: '/login-templates', params: { routerId: router.id } })}
      />
    </Card>
  );
}

function PortalPlans({ routerId }: { routerId: string }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const queryKey = ['plans', routerId];

  const query = useQuery({ queryKey, queryFn: () => api.plans.list(routerId) });
  const toggle = useMutation({
    mutationFn: ({ plan, enabled }: { plan: Plan; enabled: boolean }) =>
      api.plans.update(routerId, plan.id, { publicSaleEnabled: enabled }),
    onError: (e) => toast.error(describeError(e).message),
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });

  if (query.isPending) return <SkeletonCard lines={2} />;
  if (query.isError) return <Banner>{describeError(query.error).message}</Banner>;

  const plans = query.data.filter((p) => p.status === 'ACTIVE');
  if (plans.length === 0) return <Banner tone="warning">{t('onlineSales.noPlan')}</Banner>;

  return (
    <View style={{ gap: space.sm }}>
      <Label>{t('onlineSales.plansOnSale')}</Label>
      {plans.map((plan) => {
        // Un forfait gratuit ne peut pas être encaissé : le serveur le refuse à la commande.
        const sellable = plan.priceXof > 0;
        return (
          <Row key={plan.id} style={{ gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: type.body }}>{plan.name}</Text>
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                {sellable
                  ? t('onlineSales.planPrice', { price: formatNumber(plan.priceXof, i18n.language) })
                  : t('onlineSales.planFree')}
              </Text>
            </View>
            <Switch
              value={sellable && (plan.publicSaleEnabled ?? false)}
              disabled={!sellable || toggle.isPending}
              onValueChange={(enabled) => toggle.mutate({ plan, enabled })}
              trackColor={{ false: theme.border, true: theme.primary }}
              thumbColor={theme.onStrong}
              accessibilityLabel={plan.name}
            />
          </Row>
        );
      })}
    </View>
  );
}
