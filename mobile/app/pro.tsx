export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useMemo, useState } from 'react';
import { Platform, ScrollView, View, Text } from 'react-native';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { SubscriptionStatus } from '@/src/components/SubscriptionStatus';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { router as navRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/src/lib/api';
import { describeError } from '@/src/lib/errors';
import { billingPeriod, formatXof, loadTiers, periodPrice } from '@/src/config/tiers';
import {
  Button,
  ErrorState,
  FadeIn,
  icon,
  IconChip,
  Press,
  radius,
  Row,
  space,
  Skeleton,
  Subtitle,
  Title,
  type as typeScale,
  useToast,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { useAuth } from '@/src/providers/auth-provider';
import { ProAdvisor } from '@/src/components/ProAdvisor';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { BillingToggle } from '@/src/components/pro/BillingToggle';
import { TierCard } from '@/src/components/pro/TierCard';

export default function ProScreen() {
  return canPurchaseInApp(Platform.OS, DISTRIBUTION) ? <ProPurchaseScreen /> : <SubscriptionStatus />;
}

function ProPurchaseScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { entitlement } = useAuth();
  const currentKey = entitlement.tier === 'PRO' ? entitlement.tierKey : null;
  const toast = useToast();

  // La grille vient du serveur : c'est le super admin qui fixe les prix, plus
  // une constante embarquée dans l'APK.
  const tiersQuery = useQuery({ queryKey: ['tiers'], queryFn: loadTiers });
  const tiers = useMemo(() => tiersQuery.data ?? [], [tiersQuery.data]);

  const [annual, setAnnual] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [advised, setAdvised] = useState<string | null>(null);
  const [advisorNote, setAdvisorNote] = useState<string | null>(null);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  // La barre d'action est posée au-dessus de la barre d'onglets : le scroll doit
  // libérer sa hauteur réelle, sinon la dernière formule passe dessous.
  const [actionHeight, setActionHeight] = useState(0);

  // Sélection par défaut : la formule mise en avant par la grille, sinon celle
  // du milieu. Rien n'est codé en dur sur une clé précise.
  const tier =
    tiers.find((t) => t.key === selectedKey) ??
    tiers.find((t) => t.badge) ??
    tiers[Math.floor(tiers.length / 2)] ??
    null;
  // Monter est libre ; descendre passe par le support (utilisateurs, accès distants et
  // sauvegardes déjà créés à traiter). Le rang se déduit du prix, pas d'une clé figée.
  const currentTier = tiers.find((ti) => ti.key === currentKey) ?? null;
  const isDowngrade = Boolean(tier && currentTier && tier.monthlyXof < currentTier.monthlyXof);

  async function requestActivation() {
    if (!tier) return;
    setBusy(true);
    try {
      // Le serveur plafonne la note à 280 caractères (requestUpgradeSchema) :
      // au-delà la demande était rejetée en 400 sans que rien ne l'explique.
      const note = (advisorNote ?? `Choix direct depuis la grille`).slice(0, 280);
      await api.subscriptions.requestUpgrade({
        note,
        tierKey: tier.key,
        billingPeriod: billingPeriod(annual),
      });
      setRequested(true);
      // Texte du flux réel : l'activation suit la confirmation du webhook SasPay (jamais immédiate).
      toast.success(t('pro.activationAuto'));
      navRouter.push({
        pathname: '/payment-saspay',
        params: {
          tierKey: tier.key,
          tierName: tier.name,
          billingPeriod: billingPeriod(annual),
        },
      });
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBusy(false);
    }
  }

  const showAction = !requested && tier !== null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('pro.title')} back />
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.bg }}
        contentContainerStyle={{
          padding: space.lg,
          gap: space.xl,
          // La barre d'action disparaît une fois la demande envoyée : sans ça,
          // sa hauteur mesurée resterait en espace vide sous la dernière formule.
          paddingBottom: navHeight + (showAction ? actionHeight : 0),
        }}
      >
        <FadeIn>
          <View style={{ gap: space.xs }}>
            <Title>{t('pro.levelUp')}</Title>
            <Subtitle>{t('pro.unlockFeatures')}</Subtitle>
          </View>
        </FadeIn>

        {/* Le point d'entrée du conseiller est mis avant les prix : c'est la
            question que se pose le client à cet instant précis. */}
        <FadeIn delay={60}>
          <Press accessibilityLabel={t('pro.openAdvisor')} onPress={() => setAdvisorOpen(true)}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.md,
                backgroundColor: withAlpha(theme.primary, 0.08),
                borderRadius: radius.lg,
                padding: space.lg,
              }}
            >
              <IconChip name="sparkles" color={theme.primary} size="lg" outlined />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.text, fontSize: typeScale.bodyLg, fontWeight: weight.bold }}>
                  {t('pro.whichOne')}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: typeScale.caption, marginTop: 2 }}>
                  {t('pro.advisorSubtitle')}
                </Text>
              </View>
              <View style={{ width: icon.md, alignItems: 'center' }}>
                <Ionicons name="chevron-forward" size={icon.md} color={theme.primary} />
              </View>
            </View>
          </Press>
        </FadeIn>

        <FadeIn delay={120}>
          <BillingToggle annual={annual} discount={tier?.annualDiscount ?? 20} onChange={setAnnual} />
        </FadeIn>

        {tiersQuery.isLoading ? (
          <View style={{ gap: space.lg }}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} height={230} radius={radius.lg} />
            ))}
          </View>
        ) : tiersQuery.isError ? (
          <ErrorState
            message={describeError(tiersQuery.error).message}
            onRetry={() => tiersQuery.refetch()}
            retrying={tiersQuery.isFetching}
          />
        ) : (
          <View style={{ gap: space.lg }}>
            {tiers.map((ti, i) => (
              <FadeIn key={ti.key} delay={160 + i * 60}>
                <TierCard
                  tier={ti}
                  annual={annual}
                  selected={tier?.key === ti.key}
                  recommended={ti.key === advised}
                  current={ti.key === currentKey}
                  onPress={() => setSelectedKey(ti.key)}
                />
              </FadeIn>
            ))}
          </View>
        )}

        {requested ? (
          <FadeIn>
            <Row
              style={{
                gap: space.md,
                alignItems: 'flex-start',
                backgroundColor: withAlpha(theme.success, 0.08),
                borderRadius: radius.md,
                padding: space.lg,
              }}
            >
              <View style={{ width: icon.lg, alignItems: 'center' }}>
                <Ionicons name="checkmark-circle" size={icon.lg} color={theme.success} />
              </View>
              <Text style={{ color: theme.text, fontSize: typeScale.body, flex: 1 }}>{t('pro.requestSent')}</Text>
            </Row>
          </FadeIn>
        ) : null}

        <Text
          style={{
            color: theme.textMuted,
            fontSize: typeScale.caption,
            textAlign: 'center',
          }}
        >
          {t('pro.manualPayment')}
        </Text>
      </ScrollView>

      {/* L'action d'achat reste atteignable : avant, elle vivait sous trois
          cartes de formules et il fallait tout faire défiler pour la revoir. */}
      {showAction ? (
        <View
          onLayout={(e) => setActionHeight(e.nativeEvent.layout.height)}
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: navHeight,
            paddingHorizontal: space.lg,
            paddingTop: space.md,
            paddingBottom: space.md,
            backgroundColor: theme.bg,
            borderTopWidth: 1,
            borderTopColor: theme.border,
          }}
        >
          <Button
            title={
              isDowngrade
                ? t('pro.downgradeViaSupport')
                : t(tier.key === currentKey ? 'pro.renew' : 'pro.requestActivation', {
                    name: tier.name,
                    price: formatXof(periodPrice(tier, annual)),
                  })
            }
            variant={isDowngrade ? 'ghost' : 'gold'}
            onPress={isDowngrade ? () => navRouter.push('/support') : requestActivation}
            loading={busy}
          />
        </View>
      ) : null}

      <ProAdvisor
        visible={advisorOpen}
        tiers={tiers}
        onClose={() => setAdvisorOpen(false)}
        onAccept={(key, note) => {
          setSelectedKey(key);
          setAdvised(key);
          setAdvisorNote(note);
          setAdvisorOpen(false);
          setRequested(false);
          toast.show(t('pro.formulaSelected', { name: tiers.find((ti) => ti.key === key)?.name }), 'info');
        }}
      />
      <BottomNav />
    </View>
  );
}
