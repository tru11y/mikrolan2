export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { canPurchaseInApp } from '@/src/lib/platformPolicy';
import { DISTRIBUTION } from '@/src/lib/appDistribution';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  api,
  extractErrorMessage,
  type RouterHealth,
  type RouterItem,
  type RouterLinkAuthMode,
  type RouterLinkUsage,
  type RouterLinkView,
} from '@/src/lib/api';
import { modeLabel } from '@/src/lib/enumLabels';
import { useAuth } from '@/src/providers/auth-provider';
import { useTheme } from '@/src/providers/theme-provider';
import {
  AuroraCard,
  Badge,
  Button,
  ConfirmDialog,
  ErrorState,
  Field,
  FadeIn,
  IconChip,
  Label,
  NumberField,
  Press,
  Row,
  SectionTitle,
  SegmentedOption,
  SkeletonCard,
  Subtitle,
  Title,
  type Tone,
  icon,
  radius,
  routerHealth,
  space,
  type,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { RouterStatusDot } from '@/src/components/RouterStatusDot';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';

/**
 * Liaison de routeurs (option payante Entreprise) : mutualiser 2+ routeurs sur
 * un seul hotspot avec quota partagé (RADIUS). Les cadenas et toute la décision
 * métier viennent du serveur : l'écran lit `entitlement.routerLinking` et
 * délègue chaque action à l'API (jamais de logique métier ici).
 */
export default function RouterLinksScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const qc = useQueryClient();
  const navHeight = useBottomNavHeight();
  const { entitlement } = useAuth();

  if (!entitlement.routerLinking) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('routerLinks.title')} back />
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}>
          <FadeIn>
            <AuroraCard style={{ gap: space.md }}>
              <IconChip name="git-network-outline" color={theme.primaryText} size="lg" outlined />
              <Text style={{ color: theme.primaryText, fontSize: type.h2, fontWeight: weight.heavy }}>
                {t('routerLinks.lockedTitle')}
              </Text>
              <Text style={{ color: theme.primaryText, opacity: 0.85, fontSize: type.body, lineHeight: 20 }}>
                {t('routerLinks.lockedBody')}
              </Text>
            </AuroraCard>
          </FadeIn>
          <HowItWorks theme={theme} t={t} />
          {canPurchaseInApp(Platform.OS, DISTRIBUTION) ? (
            <Button title={t('routerLinks.seePlans')} variant="gold" onPress={() => router.push('/pro')} />
          ) : null}
        </ScrollView>
        <BottomNav active="index" />
      </View>
    );
  }

  return <RouterLinksManager theme={theme} router={router} qc={qc} navHeight={navHeight} />;
}

type ThemeColors = ReturnType<typeof useTheme>;

function RouterLinksManager({
  theme,
  router,
  qc,
  navHeight,
}: {
  theme: ThemeColors;
  router: ReturnType<typeof useRouter>;
  qc: ReturnType<typeof useQueryClient>;
  navHeight: number;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createInitial, setCreateInitial] = useState<CreateLinkInitial | null>(null);
  const [createNonce, setCreateNonce] = useState(0);
  const [addTarget, setAddTarget] = useState<RouterLinkView | null>(null);
  const [renameTarget, setRenameTarget] = useState<RouterLinkView | null>(null);
  const [quotaTarget, setQuotaTarget] = useState<RouterLinkView | null>(null);
  const [confirm, setConfirm] = useState<{ linkId: string; routerId: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RouterLinkView | null>(null);

  const openCreate = (initial: CreateLinkInitial | null) => {
    setCreateInitial(initial);
    setCreateNonce((n) => n + 1);
    setShowCreate(true);
  };
  const duplicate = (link: RouterLinkView) =>
    openCreate({
      name: t('routerLinks.duplicateSuffix', { name: link.name }),
      authMode: link.authMode,
      routerIds: link.routers.map((m) => m.routerId),
    });

  const linksQuery = useQuery({ queryKey: ['router-links'], queryFn: () => api.routerLinks.list() });
  const routersQuery = useQuery({ queryKey: ['routers'], queryFn: () => api.routers.list() });

  const invalidate = () => qc.invalidateQueries({ queryKey: ['router-links'] });
  const run = <T,>(fn: () => Promise<T>) => {
    setError(null);
    return fn().catch((e) => {
      setError(extractErrorMessage(e));
      throw e;
    });
  };

  const createM = useMutation({
    mutationFn: (v: {
      name: string;
      authMode: RouterLinkAuthMode;
      routerIds: string[];
      linkQuotaMb: number | null;
    }) => api.routerLinks.create(v),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });
  const addMembersM = useMutation({
    mutationFn: (v: { linkId: string; routerIds: string[] }) =>
      api.routerLinks.addMembers(v.linkId, v.routerIds),
    onSuccess: () => {
      setAddTarget(null);
      invalidate();
    },
  });
  const renameM = useMutation({
    mutationFn: (v: { id: string; name: string }) => api.routerLinks.rename(v.id, v.name),
    onSuccess: () => {
      setRenameTarget(null);
      invalidate();
    },
  });
  const quotaM = useMutation({
    mutationFn: (v: { id: string; linkQuotaMb: number | null }) =>
      api.routerLinks.setQuota(v.id, v.linkQuotaMb),
    onSuccess: (_data, v) => {
      setQuotaTarget(null);
      invalidate();
      qc.invalidateQueries({ queryKey: ['router-link-usage', v.id] });
    },
  });
  const activateM = useMutation({ mutationFn: (id: string) => api.routerLinks.activate(id), onSuccess: invalidate });
  const deactivateM = useMutation({ mutationFn: (id: string) => api.routerLinks.deactivate(id), onSuccess: invalidate });
  const deleteM = useMutation({ mutationFn: (id: string) => api.routerLinks.remove(id), onSuccess: invalidate });
  const removeM = useMutation({
    mutationFn: (v: { linkId: string; routerId: string }) => api.routerLinks.removeMember(v.linkId, v.routerId),
    onSuccess: invalidate,
  });

  const links = linksQuery.data ?? [];
  const routers = routersQuery.data ?? [];
  const busy = activateM.isPending || deactivateM.isPending;

  const healthByRouter = useMemo(() => {
    const m = new Map<string, RouterHealth>();
    for (const r of routers) m.set(r.id, r.health);
    return m;
  }, [routers]);

  const sharedRouterCount = useMemo(() => {
    const ids = new Set<string>();
    for (const l of links) for (const m of l.routers) ids.add(m.routerId);
    return ids.size;
  }, [links]);

  const loading = linksQuery.isLoading;
  const failed = linksQuery.isError && links.length === 0;
  const empty = !loading && !failed && links.length === 0;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('routerLinks.title')} back />
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: navHeight }}>
        {error ? (
          <ErrorState message={error} onRetry={() => setError(null)} compact />
        ) : null}

        {!loading && !empty ? (
          <FadeIn>
            <AuroraCard style={{ gap: space.md }}>
              <Row style={{ alignItems: 'flex-start' }}>
                <View style={{ flex: 1, gap: space.xs }}>
                  <Text style={{ color: theme.primaryText, fontSize: type.title, fontWeight: weight.heavy }}>
                    {t('routerLinks.heroTitle')}
                  </Text>
                  <Text style={{ color: theme.primaryText, opacity: 0.85, fontSize: type.caption, lineHeight: 18 }}>
                    {t('routerLinks.menuSubtitle')}
                  </Text>
                </View>
                <IconChip name="git-network-outline" color={theme.primaryText} size="md" outlined />
              </Row>
              <Row style={{ gap: space.xl, justifyContent: 'flex-start' }}>
                <HeroStat value={links.length} label={t('routerLinks.statLinks', { count: links.length })} theme={theme} />
                <HeroStat
                  value={sharedRouterCount}
                  label={t('routerLinks.statRouters', { count: sharedRouterCount })}
                  theme={theme}
                />
              </Row>
            </AuroraCard>
          </FadeIn>
        ) : null}

        {!loading && !failed ? (
          <Button title={t('routerLinks.newLink')} onPress={() => openCreate(null)} />
        ) : null}

        {loading ? (
          <>
            <SkeletonCard lines={2} />
            <SkeletonCard lines={3} />
          </>
        ) : failed ? (
          <ErrorState
            message={t('routerLinks.loadError')}
            onRetry={() => linksQuery.refetch()}
            retrying={linksQuery.isRefetching}
          />
        ) : empty ? (
          <EmptyState theme={theme} t={t} onCreate={() => setShowCreate(true)} />
        ) : (
          links.map((link, i) => (
            <FadeIn key={link.id} delay={i * 55}>
              <LinkCard
                link={link}
                theme={theme}
                healthByRouter={healthByRouter}
                busy={busy}
                onActivate={() => run(() => activateM.mutateAsync(link.id)).catch(() => {})}
                onDeactivate={() => run(() => deactivateM.mutateAsync(link.id)).catch(() => {})}
                onRemoveMember={(routerId) => setConfirm({ linkId: link.id, routerId })}
                onAddMembers={() => setAddTarget(link)}
                onRename={() => setRenameTarget(link)}
                onDuplicate={() => duplicate(link)}
                onEditQuota={() => setQuotaTarget(link)}
                onDelete={() => setDeleteTarget(link)}
              />
            </FadeIn>
          ))
        )}
      </ScrollView>

      <CreateLinkSheet
        key={createNonce}
        visible={showCreate}
        initial={createInitial}
        theme={theme}
        routers={routers}
        healthByRouter={healthByRouter}
        submitting={createM.isPending}
        onClose={() => setShowCreate(false)}
        onSubmit={(v) => run(() => createM.mutateAsync(v)).catch(() => {})}
      />

      <RenameLinkSheet
        link={renameTarget}
        theme={theme}
        submitting={renameM.isPending}
        onClose={() => setRenameTarget(null)}
        onSubmit={(name) =>
          renameTarget && run(() => renameM.mutateAsync({ id: renameTarget.id, name })).catch(() => {})
        }
      />

      <QuotaSheet
        link={quotaTarget}
        theme={theme}
        submitting={quotaM.isPending}
        onClose={() => setQuotaTarget(null)}
        onSubmit={(linkQuotaMb) =>
          quotaTarget &&
          run(() => quotaM.mutateAsync({ id: quotaTarget.id, linkQuotaMb })).catch(() => {})
        }
      />

      <AddMembersSheet
        link={addTarget}
        theme={theme}
        routers={routers}
        healthByRouter={healthByRouter}
        submitting={addMembersM.isPending}
        onClose={() => setAddTarget(null)}
        onSubmit={(routerIds) =>
          addTarget && run(() => addMembersM.mutateAsync({ linkId: addTarget.id, routerIds })).catch(() => {})
        }
      />

      <ConfirmDialog
        visible={confirm !== null}
        icon="close-circle-outline"
        title={t('routerLinks.removeRouterTitle')}
        message={t('routerLinks.removeRouterMessage')}
        confirmLabel={t('routerLinks.remove')}
        tone="danger"
        busy={removeM.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          if (c) run(() => removeM.mutateAsync(c)).catch(() => {});
        }}
      />

      <ConfirmDialog
        visible={deleteTarget !== null}
        icon="trash-outline"
        title={t('routerLinks.deleteLinkTitle')}
        message={t('routerLinks.deleteLinkMessage', { name: deleteTarget?.name ?? '' })}
        confirmLabel={t('routerLinks.deleteLink')}
        tone="danger"
        busy={deleteM.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const l = deleteTarget;
          setDeleteTarget(null);
          if (l) run(() => deleteM.mutateAsync(l.id)).catch(() => {});
        }}
      />
      <BottomNav active="index" />
    </View>
  );
}

function HeroStat({ value, label, theme }: { value: number; label: string; theme: ThemeColors }) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: theme.primaryText, fontSize: type.h1, fontWeight: weight.heavy }}>{value}</Text>
      <Text style={{ color: theme.primaryText, opacity: 0.8, fontSize: type.micro }}>{label}</Text>
    </View>
  );
}

function HowItWorks({ theme, t }: { theme: ThemeColors; t: TFunction }) {
  const steps: Array<{ icon: keyof typeof Ionicons.glyphMap; text: string }> = [
    { icon: 'add-circle-outline', text: t('routerLinks.step1') },
    { icon: 'git-network-outline', text: t('routerLinks.step2') },
    { icon: 'ticket-outline', text: t('routerLinks.step3') },
  ];
  return (
    <View
      style={{
        backgroundColor: theme.surface,
        borderRadius: radius.lg,
        padding: space.lg,
        gap: space.md,
      }}
    >
      <SectionTitle>{t('routerLinks.howTitle')}</SectionTitle>
      {steps.map((s, i) => (
        <Row key={i} style={{ justifyContent: 'flex-start', gap: space.md, alignItems: 'center' }}>
          <IconChip name={s.icon} color={theme.primary} size="sm" />
          <Text style={{ color: theme.textMuted, fontSize: type.body, flex: 1, lineHeight: 19 }}>{s.text}</Text>
        </Row>
      ))}
    </View>
  );
}

function EmptyState({
  theme,
  t,
  onCreate,
}: {
  theme: ThemeColors;
  t: TFunction;
  onCreate: () => void;
}) {
  return (
    <FadeIn style={{ gap: space.lg }}>
      <View
        style={{
          backgroundColor: theme.surface,
          borderRadius: radius.lg,
          padding: space.xl,
          gap: space.md,
          alignItems: 'center',
        }}
      >
        <IconChip name="git-network-outline" color={theme.primary} size="xl" outlined />
        <Title>{t('routerLinks.emptyTitle')}</Title>
        <Text style={{ color: theme.textMuted, textAlign: 'center', fontSize: type.body, lineHeight: 20 }}>
          {t('routerLinks.emptyBody')}
        </Text>
      </View>
      <HowItWorks theme={theme} t={t} />
      <Button title={t('routerLinks.newLink')} onPress={onCreate} />
    </FadeIn>
  );
}

type CreateLinkInitial = { name: string; authMode: RouterLinkAuthMode; routerIds: string[] };

// ─── Statut d'un lien ────────────────────────────────────────────────────────

function linkStatus(link: RouterLinkView, t: TFunction): { label: string; tone: Tone } {
  const isRadius = link.authMode === 'RADIUS';
  // « Actif » (RADIUS) = au moins un routeur provisionné (radiusReadyAt) ;
  // `status` reste le cycle de vie (ARCHIVED).
  const isActive = isRadius
    ? link.routers.some((m) => m.radiusReadyAt !== null)
    : link.status === 'ACTIVE';
  if (isActive) return { label: t('routerLinks.statusActive'), tone: 'success' };
  if (isRadius) return { label: t('routerLinks.statusInactive'), tone: 'warning' };
  return { label: t('routerLinks.statusArchived'), tone: 'muted' };
}

function LinkCard({
  link,
  theme,
  healthByRouter,
  busy,
  onActivate,
  onDeactivate,
  onRemoveMember,
  onAddMembers,
  onRename,
  onDuplicate,
  onEditQuota,
  onDelete,
}: {
  link: RouterLinkView;
  theme: ThemeColors;
  healthByRouter: Map<string, RouterHealth>;
  busy: boolean;
  onActivate: () => void;
  onDeactivate: () => void;
  onRemoveMember: (routerId: string) => void;
  onAddMembers: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onEditQuota: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const isRadius = link.authMode === 'RADIUS';
  const status = linkStatus(link, t);
  const isActive = status.tone === 'success';

  return (
    <View style={{ backgroundColor: theme.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md }}>
      <Row style={{ alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: space.xs }}>
          <Title>{link.name}</Title>
          <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
            <Ionicons
              name={isRadius ? 'shield-checkmark-outline' : 'link-outline'}
              size={icon.sm}
              color={theme.textMuted}
            />
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {isRadius ? t('routerLinks.modeSharedQuota') : t('routerLinks.modeNoSharedQuota')}
            </Text>
          </Row>
        </View>
        <View style={{ alignItems: 'flex-end', gap: space.sm }}>
          <Badge label={status.label} tone={status.tone} />
          <Row style={{ gap: space.md }}>
            <Press onPress={onRename} hitSlop={8} accessibilityLabel={t('routerLinks.renameA11y')}>
              <Ionicons name="create-outline" size={icon.md} color={theme.textMuted} />
            </Press>
            <Press onPress={onDuplicate} hitSlop={8} accessibilityLabel={t('routerLinks.duplicateA11y')}>
              <Ionicons name="copy-outline" size={icon.md} color={theme.textMuted} />
            </Press>
          </Row>
        </View>
      </Row>

      <View style={{ height: 1, backgroundColor: theme.border }} />

      <Label>{t('routerLinks.membersTitle', { count: link.routers.length })}</Label>
      <View style={{ gap: space.sm }}>
        {link.routers.map((m) => {
          const health = healthByRouter.get(m.routerId) ?? 'UNKNOWN';
          const hc = routerHealth(t, health);
          return (
            <Row key={m.routerId} style={{ gap: space.md }}>
              <Row style={{ flex: 1, justifyContent: 'flex-start', gap: space.sm }}>
                <RouterStatusDot health={health} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.text, fontSize: type.body }} numberOfLines={1}>
                    {m.router.alias ?? m.router.identity}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                    {modeLabel(t, m.router.mode)} · {hc.label}
                  </Text>
                </View>
              </Row>
              {isRadius ? (
                <Badge
                  label={m.radiusReadyAt ? t('routerLinks.memberReady') : t('routerLinks.memberPending')}
                  tone={m.radiusReadyAt ? 'success' : 'warning'}
                />
              ) : null}
              <Press
                onPress={() => onRemoveMember(m.routerId)}
                hitSlop={8}
                accessibilityLabel={t('routerLinks.removeRouterA11y')}
              >
                <Ionicons name="close-circle-outline" size={icon.md} color={theme.danger} />
              </Press>
            </Row>
          );
        })}
      </View>

      {isRadius ? (
        <SharedUsage linkId={link.id} linkQuotaMb={link.linkQuotaMb} theme={theme} onEditQuota={onEditQuota} />
      ) : null}

      <Row style={{ gap: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button title={t('routerLinks.addRouters')} variant="ghost" onPress={onAddMembers} />
        </View>
        {isRadius ? (
          <View style={{ flex: 1 }}>
            <Button
              title={isActive ? t('routerLinks.deactivate') : t('routerLinks.activate')}
              variant={isActive ? 'danger' : 'primary'}
              onPress={isActive ? onDeactivate : onActivate}
              loading={busy}
            />
          </View>
        ) : null}
      </Row>

      <Press
        onPress={onDelete}
        hitSlop={8}
        accessibilityLabel={t('routerLinks.deleteLink')}
        style={{ alignItems: 'center', paddingVertical: space.xs }}
      >
        <Row style={{ justifyContent: 'center', gap: space.xs }}>
          <Ionicons name="trash-outline" size={icon.sm} color={theme.danger} />
          <Text style={{ color: theme.danger, fontSize: type.caption, fontWeight: weight.medium }}>
            {t('routerLinks.deleteLink')}
          </Text>
        </Row>
      </Press>
    </View>
  );
}

// ─── Conso partagée (lecture) ─────────────────────────────────────────────────

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** Formate des octets en Ko/Mo/Go (unités traduites). */
function formatBytes(bytes: number, t: TFunction): string {
  if (bytes >= GB) return `${trimDecimal(bytes / GB)} ${t('routerLinks.unitGb')}`;
  if (bytes >= MB) return `${trimDecimal(bytes / MB)} ${t('routerLinks.unitMb')}`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} ${t('routerLinks.unitKb')}`;
  return `${bytes} ${t('routerLinks.unitB')}`;
}

function trimDecimal(n: number): string {
  return (Math.round(n * 10) / 10).toLocaleString();
}

function SharedUsage({
  linkId,
  linkQuotaMb,
  theme,
  onEditQuota,
}: {
  linkId: string;
  linkQuotaMb: number | null;
  theme: ThemeColors;
  onEditQuota: () => void;
}) {
  const { t } = useTranslation();
  const usageQuery = useQuery({
    queryKey: ['router-link-usage', linkId],
    queryFn: () => api.routerLinks.usage(linkId),
  });
  const usage = usageQuery.data;
  const used = usage ? Number(usage.usedBytes) : 0;
  const quota = usage?.quotaBytes != null ? Number(usage.quotaBytes) : null;
  const ratio = quota && quota > 0 ? Math.min(1, used / quota) : 0;
  const barTone = ratio >= 0.9 ? theme.danger : ratio >= 0.7 ? theme.warning : theme.primary;

  return (
    <View
      style={{
        backgroundColor: theme.surfaceAlt,
        borderRadius: radius.md,
        padding: space.md,
        gap: space.sm,
      }}
    >
      <Row>
        <Label>{t('routerLinks.sharedUsageTitle')}</Label>
        <Press onPress={onEditQuota} hitSlop={8} accessibilityLabel={t('routerLinks.editQuotaA11y')}>
          <Row style={{ gap: space.xs }}>
            <Ionicons name="options-outline" size={icon.sm} color={theme.textMuted} />
            <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
              {t('routerLinks.editQuota')}
            </Text>
          </Row>
        </Press>
      </Row>

      {usageQuery.isLoading ? (
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{t('common.loading')}</Text>
      ) : usageQuery.isError ? (
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
          {t('routerLinks.usageError')}
        </Text>
      ) : (
        <>
          {quota !== null ? (
            <>
              <View
                style={{
                  height: 8,
                  borderRadius: radius.pill,
                  backgroundColor: theme.border,
                  overflow: 'hidden',
                }}
              >
                <View
                  style={{
                    width: `${Math.max(2, ratio * 100)}%`,
                    height: '100%',
                    backgroundColor: barTone,
                    borderRadius: radius.pill,
                  }}
                />
              </View>
              <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.semibold }}>
                {t('routerLinks.sharedUsageOf', {
                  used: formatBytes(used, t),
                  quota: formatBytes(quota, t),
                })}
              </Text>
            </>
          ) : (
            <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: weight.semibold }}>
              {t('routerLinks.sharedUsageUnlimited', { used: formatBytes(used, t) })}
            </Text>
          )}
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {t('routerLinks.activeSessions', { count: usage?.activeSessions ?? 0 })}
          </Text>
        </>
      )}
    </View>
  );
}

// ─── Sélecteur de routeurs partagé (création + ajout) ─────────────────────────

function RouterPickRow({
  router,
  theme,
  health,
  selected,
  onToggle,
}: {
  router: RouterItem;
  theme: ThemeColors;
  health: RouterHealth;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const hc = routerHealth(t, health);
  return (
    <Press
      onPress={onToggle}
      accessibilityRole="radio"
      accessibilityLabel={router.alias ?? router.identity}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: space.md,
        borderWidth: 1,
        borderColor: selected ? theme.primary : theme.border,
        backgroundColor: selected ? withAlpha(theme.primary, 0.08) : theme.surfaceAlt,
        borderRadius: radius.md,
        gap: space.sm,
      }}
    >
      <Row style={{ flex: 1, justifyContent: 'flex-start', gap: space.sm }}>
        <RouterStatusDot health={health} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontWeight: weight.semibold }} numberOfLines={1}>
            {router.alias ?? router.identity}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
            {modeLabel(t, router.mode)} · {hc.label}
          </Text>
        </View>
      </Row>
      <Ionicons
        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
        size={icon.lg}
        color={selected ? theme.primary : theme.textMuted}
      />
    </Press>
  );
}

function SheetFrame({
  visible,
  theme,
  title,
  onClose,
  children,
}: {
  visible: boolean;
  theme: ThemeColors;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000000cc', justifyContent: 'flex-end' }}>
        <View
          style={{
            backgroundColor: theme.surface,
            borderTopLeftRadius: radius.xl,
            borderTopRightRadius: radius.xl,
            maxHeight: '88%',
          }}
        >
          <Row style={{ padding: space.lg, paddingBottom: space.md }}>
            <Title>{title}</Title>
            <Press onPress={onClose} hitSlop={10} accessibilityLabel="Fermer">
              <Ionicons name="close" size={icon.lg} color={theme.textMuted} />
            </Press>
          </Row>
          <ScrollView
            contentContainerStyle={{ padding: space.lg, paddingTop: 0, gap: space.md }}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function CreateLinkSheet({
  visible,
  initial,
  theme,
  routers,
  healthByRouter,
  submitting,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  initial: CreateLinkInitial | null;
  theme: ThemeColors;
  routers: RouterItem[];
  healthByRouter: Map<string, RouterHealth>;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (v: {
    name: string;
    authMode: RouterLinkAuthMode;
    routerIds: string[];
    linkQuotaMb: number | null;
  }) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [authMode, setAuthMode] = useState<RouterLinkAuthMode>(initial?.authMode ?? 'RADIUS');
  const [selected, setSelected] = useState<string[]>(initial?.routerIds ?? []);
  const [quotaMb, setQuotaMb] = useState('');

  const reset = () => {
    setName('');
    setAuthMode('RADIUS');
    setSelected([]);
    setQuotaMb('');
  };

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const canCreate = name.trim().length > 0 && selected.length >= 1 && !submitting;
  const parsedQuota = quotaMb.trim() === '' ? null : Number.parseInt(quotaMb, 10);

  return (
    <SheetFrame
      visible={visible}
      theme={theme}
      title={t('routerLinks.newLink')}
      onClose={() => {
        reset();
        onClose();
      }}
    >
      <Field
        label={t('routerLinks.linkName')}
        value={name}
        onChangeText={setName}
        placeholder={t('routerLinks.linkNamePlaceholder')}
      />

      <Subtitle>{t('routerLinks.sharingMode')}</Subtitle>
      <Row style={{ gap: space.sm, alignItems: 'stretch' }}>
        <SegmentedOption
          active={authMode === 'RADIUS'}
          onPress={() => setAuthMode('RADIUS')}
          title={t('routerLinks.sharedQuotaTitle')}
          desc={t('routerLinks.sharedQuotaDesc')}
          icon="shield-checkmark-outline"
        />
        <SegmentedOption
          active={authMode === 'DIRECT'}
          onPress={() => setAuthMode('DIRECT')}
          title={t('routerLinks.noSharedQuotaTitle')}
          desc={t('routerLinks.noSharedQuotaDesc')}
          icon="link-outline"
        />
      </Row>
      {authMode === 'RADIUS' ? (
        <>
          <Row style={{ justifyContent: 'flex-start', gap: space.xs + 2 }}>
            <Ionicons name="information-circle-outline" size={icon.sm} color={theme.textMuted} />
            <Text style={{ color: theme.textMuted, fontSize: type.micro, flex: 1 }}>
              {t('routerLinks.sharedQuotaNeedsRemote', { mode: modeLabel(t, 'REMOTE') })}
            </Text>
          </Row>
          <NumberField
            label={t('routerLinks.quotaLabel')}
            value={quotaMb}
            onChangeValue={setQuotaMb}
            min={1}
            optional
            placeholder={t('routerLinks.quotaPlaceholder')}
            hint={t('routerLinks.quotaHint')}
          />
        </>
      ) : null}

      <Subtitle>{t('routerLinks.routersInLink')}</Subtitle>
      {routers.length === 0 ? (
        <Text style={{ color: theme.textMuted }}>{t('routerLinks.noRouterAvailable')}</Text>
      ) : (
        routers.map((r) => (
          <RouterPickRow
            key={r.id}
            router={r}
            theme={theme}
            health={healthByRouter.get(r.id) ?? r.health}
            selected={selected.includes(r.id)}
            onToggle={() => toggle(r.id)}
          />
        ))
      )}

      <Row style={{ gap: space.sm, marginTop: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button
            title={t('common.cancel')}
            variant="ghost"
            onPress={() => {
              reset();
              onClose();
            }}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title={t('routerLinks.create')}
            onPress={() =>
              onSubmit({
                name: name.trim(),
                authMode,
                routerIds: selected,
                linkQuotaMb: authMode === 'RADIUS' ? parsedQuota : null,
              })
            }
            loading={submitting}
            disabled={!canCreate}
          />
        </View>
      </Row>
    </SheetFrame>
  );
}

function RenameLinkSheet({
  link,
  theme,
  submitting,
  onClose,
  onSubmit,
}: {
  link: RouterLinkView | null;
  theme: ThemeColors;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');

  useEffect(() => {
    if (link) setName(link.name);
  }, [link]);

  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && !submitting;

  return (
    <SheetFrame
      visible={link !== null}
      theme={theme}
      title={t('routerLinks.renameTitle')}
      onClose={onClose}
    >
      <Field
        label={t('routerLinks.linkName')}
        value={name}
        onChangeText={setName}
        placeholder={t('routerLinks.linkNamePlaceholder')}
      />
      <Row style={{ gap: space.sm, marginTop: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button title={t('common.cancel')} variant="ghost" onPress={onClose} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title={t('routerLinks.save')}
            onPress={() => onSubmit(trimmed)}
            loading={submitting}
            disabled={!canSave}
          />
        </View>
      </Row>
    </SheetFrame>
  );
}

function QuotaSheet({
  link,
  theme,
  submitting,
  onClose,
  onSubmit,
}: {
  link: RouterLinkView | null;
  theme: ThemeColors;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (linkQuotaMb: number | null) => void;
}) {
  const { t } = useTranslation();
  const [quotaMb, setQuotaMb] = useState('');

  useEffect(() => {
    if (link) setQuotaMb(link.linkQuotaMb != null ? String(link.linkQuotaMb) : '');
  }, [link]);

  const parsed = quotaMb.trim() === '' ? null : Number.parseInt(quotaMb, 10);

  return (
    <SheetFrame
      visible={link !== null}
      theme={theme}
      title={t('routerLinks.quotaTitle')}
      onClose={onClose}
    >
      <Text style={{ color: theme.textMuted, fontSize: type.caption, lineHeight: 18 }}>
        {t('routerLinks.quotaSheetBody')}
      </Text>
      <NumberField
        label={t('routerLinks.quotaLabel')}
        value={quotaMb}
        onChangeValue={setQuotaMb}
        min={1}
        optional
        placeholder={t('routerLinks.quotaPlaceholder')}
        hint={t('routerLinks.quotaHint')}
      />
      <Row style={{ gap: space.sm, marginTop: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button title={t('common.cancel')} variant="ghost" onPress={onClose} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title={t('routerLinks.save')}
            onPress={() => onSubmit(parsed)}
            loading={submitting}
            disabled={submitting}
          />
        </View>
      </Row>
    </SheetFrame>
  );
}

function AddMembersSheet({
  link,
  theme,
  routers,
  healthByRouter,
  submitting,
  onClose,
  onSubmit,
}: {
  link: RouterLinkView | null;
  theme: ThemeColors;
  routers: RouterItem[];
  healthByRouter: Map<string, RouterHealth>;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (routerIds: string[]) => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string[]>([]);

  const memberIds = useMemo(() => new Set(link?.routers.map((m) => m.routerId) ?? []), [link]);
  const available = useMemo(() => routers.filter((r) => !memberIds.has(r.id)), [routers, memberIds]);

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <SheetFrame
      visible={link !== null}
      theme={theme}
      title={t('routerLinks.addRouters')}
      onClose={() => {
        setSelected([]);
        onClose();
      }}
    >
      {available.length === 0 ? (
        <Text style={{ color: theme.textMuted }}>{t('routerLinks.noRouterToAdd')}</Text>
      ) : (
        available.map((r) => (
          <RouterPickRow
            key={r.id}
            router={r}
            theme={theme}
            health={healthByRouter.get(r.id) ?? r.health}
            selected={selected.includes(r.id)}
            onToggle={() => toggle(r.id)}
          />
        ))
      )}
      <Row style={{ gap: space.sm, marginTop: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button
            title={t('common.cancel')}
            variant="ghost"
            onPress={() => {
              setSelected([]);
              onClose();
            }}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title={t('routerLinks.addRouters')}
            onPress={() => {
              onSubmit(selected);
              setSelected([]);
            }}
            loading={submitting}
            disabled={selected.length === 0 || submitting}
          />
        </View>
      </Row>
    </SheetFrame>
  );
}
