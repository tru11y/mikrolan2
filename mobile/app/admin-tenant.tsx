export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { Modal, ScrollView, TextInput, TouchableOpacity, View, Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { api, type AdminTenantDetail } from '@/src/lib/api';
import { invoicePaymentKey } from '@/src/lib/invoicePayment';
import { describeError, errorMessage } from '@/src/lib/errors';
import {
  accountStatusLabel,
  billingPeriodLabel,
  modeLabel,
  paymentStatusLabel,
  planLabel,
  roleLabel,
} from '@/src/lib/enumLabels';
import { formatXof } from '@/src/config/tiers';
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  FadeIn,
  OutlinedField,
  Press,
  radius,
  Row,
  SectionTitle,
  Skeleton,
  SkeletonCard,
  space,
  Subtitle,
  Title,
  type,
  useToast,
  weight,
  withAlpha,
} from '@/src/components/ui';
import { useTheme, type ThemeColors } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';

function healthColor(t: ThemeColors, status: string): string {
  switch (status) {
    case 'ONLINE': return t.success;
    case 'OFFLINE': case 'ERROR': return t.danger;
    default: return t.textMuted;
  }
}

export default function AdminTenantScreen() {
  const theme = useTheme();
  const { t: tr } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const navHeight = useBottomNavHeight();
  const toast = useToast();

  const tenantQuery = useQuery({
    queryKey: ['admin-tenant', id],
    queryFn: () => api.admin.tenant(id!),
    enabled: !!id,
  });

  const routersQuery = useQuery({
    queryKey: ['admin-tenant-routers', id],
    queryFn: () => api.admin.tenantRouters(id!),
    enabled: !!id,
  });

  const tiersQuery = useQuery({
    queryKey: ['admin-tiers'],
    queryFn: () => api.admin.tiers(),
  });

  const queryClient = useQueryClient();
  const [diagRouterId, setDiagRouterId] = useState<string | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const diagQuery = useQuery({
    queryKey: ['admin-router-diag', id, diagRouterId],
    queryFn: () => api.admin.routerDiagnostics(id!, diagRouterId!),
    enabled: !!id && !!diagRouterId,
  });

  const [rebootToken, setRebootToken] = useState<string | null>(null);

  // Suppression définitive du compte : re-saisie du nom exigée (action irréversible).
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeName, setPurgeName] = useState('');
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [routerToDelete, setRouterToDelete] = useState<{ id: string; name: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Suppression planifiée réversible (grace period).
  const [scheduleDays, setScheduleDays] = useState(7);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [cancelScheduleOpen, setCancelScheduleOpen] = useState(false);

  // Aperçu (dry-run) chargé à l'ouverture du dialogue : nombre de lignes qui
  // seraient supprimées par table, pour confirmer en connaissance de cause.
  const purgePreviewQuery = useQuery({
    queryKey: ['admin-tenant-purge-preview', id],
    queryFn: () => api.admin.previewPurge(id!),
    enabled: !!id && purgeOpen,
  });

  const purgeMutation = useMutation({
    mutationFn: () => api.admin.purgeTenant(id!),
    onSuccess: async () => {
      setPurgeOpen(false);
      setPurgeName('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'tenants'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'metrics'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'fleet'] }),
      ]);
      router.back();
    },
    onError: (e) => setPurgeError(describeError(e).message),
  });

  const invalidateTenantLists = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-tenant', id] }),
      queryClient.invalidateQueries({ queryKey: ['admin', 'tenants'] }),
      queryClient.invalidateQueries({ queryKey: ['admin', 'metrics'] }),
    ]);

  const scheduleMutation = useMutation({
    mutationFn: (days: number) => api.admin.schedulePurge(id!, days),
    onSuccess: async () => {
      setScheduleError(null);
      await invalidateTenantLists();
      toast.success(tr('adminTenant.schedulePurgeDone', { defaultValue: 'Suppression planifiée' }));
    },
    onError: (e) => setScheduleError(describeError(e).message),
  });

  const cancelScheduleMutation = useMutation({
    mutationFn: () => api.admin.cancelSchedulePurge(id!),
    onSuccess: async () => {
      setCancelScheduleOpen(false);
      await invalidateTenantLists();
      toast.success(tr('adminTenant.cancelScheduleDone', { defaultValue: 'Suppression annulée' }));
    },
    onError: (e) => toast.error(describeError(e).message),
  });

  const deleteRouterMutation = useMutation({
    mutationFn: (routerId: string) => api.admin.removeTenantRouter(id!, routerId),
    onSuccess: async () => {
      setRouterToDelete(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-tenant-routers', id] }),
        queryClient.invalidateQueries({ queryKey: ['admin-tenant', id] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'fleet'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'metrics'] }),
      ]);
    },
    onError: (e) => setDeleteError(describeError(e).message),
  });

  const enterDiagMutation = useMutation({
    mutationFn: (routerId: string) => api.admin.enterDiagnostic(id!, routerId),
    onSuccess: (data) => setRebootToken(data.confirmToken),
    onError: (e: unknown) => toast.error(errorMessage(e)),
  });

  const rebootMutation = useMutation({
    mutationFn: (routerId: string) => {
      if (!rebootToken) throw new Error('Token manquant');
      return api.admin.confirmedReboot(id!, routerId, rebootToken);
    },
    onSuccess: () => { setDiagRouterId(null); setRebootToken(null); },
    onError: (e: unknown) => toast.error(errorMessage(e)),
  });

  const [showEditSub, setShowEditSub] = useState(false);
  const [editPlan, setEditPlan] = useState<'FREE' | 'PRO'>('FREE');
  const [editTierId, setEditTierId] = useState<string | null>(null);
  const [editPeriodEnd, setEditPeriodEnd] = useState('');
  const [editRouterOverride, setEditRouterOverride] = useState('');
  const [editUserOverride, setEditUserOverride] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  function openEditSub() {
    const sub = tenantQuery.data?.subscription;
    setEditPlan(sub?.plan ?? 'FREE');
    setEditTierId(sub?.tier?.key ? (tiersQuery.data?.find((ti) => ti.key === sub.tier!.key)?.id ?? null) : null);
    setEditPeriodEnd(sub?.currentPeriodEnd ? sub.currentPeriodEnd.slice(0, 10) : '');
    setEditRouterOverride('');
    setEditUserOverride('');
    setEditError(null);
    setShowEditSub(true);
  }

  const patchMutation = useMutation({
    mutationFn: (patch: Parameters<typeof api.admin.patchSubscription>[1]) =>
      api.admin.patchSubscription(id!, patch),
    onSuccess: () => {
      setShowEditSub(false);
      queryClient.invalidateQueries({ queryKey: ['admin-tenant', id] });
    },
    onError: (e: unknown) => setEditError(errorMessage(e)),
  });

  function submitEditSub() {
    const patch: Record<string, unknown> = { plan: editPlan };
    if (editTierId) patch.tierId = editTierId;
    if (editPeriodEnd) patch.currentPeriodEnd = new Date(editPeriodEnd).toISOString();
    if (editRouterOverride) patch.routerLimitOverride = parseInt(editRouterOverride, 10) || null;
    if (editUserOverride) patch.userLimitOverride = parseInt(editUserOverride, 10) || null;
    patchMutation.mutate(patch as Parameters<typeof api.admin.patchSubscription>[1]);
  }

  const t = tenantQuery.data;
  const routers = routersQuery.data?.items ?? [];
  const tiers = tiersQuery.data ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t?.name ?? tr('adminTenant.client')} back />
      <ScrollView
        contentContainerStyle={{
          padding: space.lg,
          gap: space.xl,
          paddingBottom: navHeight,
        }}
      >
        {tenantQuery.isLoading ? (
          <View style={{ gap: space.md }}>
            <SkeletonCard />
            <SkeletonCard />
          </View>
        ) : tenantQuery.isError ? (
          <ErrorState
            message={describeError(tenantQuery.error).message}
            onRetry={() => tenantQuery.refetch()}
            retrying={tenantQuery.isFetching}
          />
        ) : t ? (
          <>
            <FadeIn>
              <Card>
                <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
                  <Title>{t.name}</Title>
                  <Badge label={accountStatusLabel(tr, t.status)} tone={t.status === 'ACTIVE' ? 'success' : 'danger'} />
                </Row>
                <Subtitle>{tr('adminTenant.createdOn', { date: new Date(t.createdAt).toLocaleDateString('fr-FR') })}</Subtitle>
                {t.subscription ? (
                  <View style={{ marginTop: space.md, gap: 4 }}>
                    <Row style={{ gap: space.sm }}>
                      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{tr('adminTenant.planLabel')}</Text>
                      <Badge label={t.subscription.tier?.name ?? planLabel(tr, t.subscription.plan)} tone={t.subscription.plan === 'PRO' ? 'gold' : 'muted'} />
                    </Row>
                    {t.subscription.currentPeriodEnd ? (
                      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                        {tr('adminTenant.expiresOn', { date: new Date(t.subscription.currentPeriodEnd).toLocaleDateString('fr-FR') })}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                <View style={{ marginTop: space.md, gap: space.sm }}>
                  <Button
                    title={tr('adminTenant.editSubscription')}
                    variant="ghost"
                    onPress={openEditSub}
                  />

                  {t.purgeScheduledAt ? (
                    <View style={{ gap: space.sm }}>
                      <Banner tone="danger">
                        {tr('adminTenant.scheduledPurgeBanner', {
                          date: new Date(t.purgeScheduledAt).toLocaleDateString('fr-FR'),
                          defaultValue: `Suppression planifiée le ${new Date(t.purgeScheduledAt).toLocaleDateString('fr-FR')}`,
                        })}
                      </Banner>
                      <Button
                        title={tr('adminTenant.cancelSchedule', { defaultValue: 'Annuler la suppression planifiée' })}
                        variant="ghost"
                        loading={cancelScheduleMutation.isPending}
                        onPress={() => setCancelScheduleOpen(true)}
                      />
                    </View>
                  ) : (
                    <View style={{ gap: space.xs }}>
                      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                        {tr('adminTenant.schedulePurgeLabel', { defaultValue: 'Planifier la suppression (J+X)' })}
                      </Text>
                      {scheduleError ? <Banner tone="danger">{scheduleError}</Banner> : null}
                      <Row style={{ gap: space.sm }}>
                        {[7, 30].map((d) => (
                          <TouchableOpacity
                            key={d}
                            onPress={() => setScheduleDays(d)}
                            accessibilityLabel={tr('adminTenant.scheduleDaysOption', { days: d, defaultValue: `${d} jours` })}
                            style={{
                              flex: 1,
                              paddingVertical: space.sm,
                              borderRadius: radius.md,
                              backgroundColor: scheduleDays === d ? theme.primary : theme.surface,
                              alignItems: 'center',
                            }}
                          >
                            <Text style={{ color: scheduleDays === d ? '#fff' : theme.text, fontWeight: '600' }}>
                              {tr('adminTenant.scheduleDaysOption', { days: d, defaultValue: `J+${d}` })}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </Row>
                      <Button
                        title={tr('adminTenant.schedulePurge', {
                          days: scheduleDays,
                          defaultValue: `Planifier la suppression (J+${scheduleDays})`,
                        })}
                        variant="ghost"
                        loading={scheduleMutation.isPending}
                        onPress={() => { setScheduleError(null); scheduleMutation.mutate(scheduleDays); }}
                      />
                    </View>
                  )}

                  <Button
                    title={tr('adminTenant.purgeAccount', { defaultValue: 'Supprimer définitivement le compte' })}
                    variant="danger"
                    onPress={() => { setPurgeName(''); setPurgeError(null); setPurgeOpen(true); }}
                  />
                </View>
              </Card>
            </FadeIn>

            <FadeIn delay={60}>
              <SectionTitle>{tr('adminTenant.usersSection', { count: t.users.length })}</SectionTitle>
              <View style={{ gap: space.sm }}>
                {t.users.map((u) => (
                  <Card key={u.id}>
                    <Row style={{ justifyContent: 'space-between' }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                          {u.name ?? u.email}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                          {u.email} — {roleLabel(tr, u.role)}
                        </Text>
                      </View>
                      <Badge label={accountStatusLabel(tr, u.status)} tone={u.status === 'ACTIVE' ? 'success' : 'danger'} />
                    </Row>
                  </Card>
                ))}
              </View>
            </FadeIn>

            <FadeIn delay={120}>
              <SectionTitle>{tr('adminTenant.routersSection', { count: routers.length })}</SectionTitle>
              {routersQuery.isLoading ? (
                <SkeletonCard />
              ) : routers.length === 0 ? (
                <Text style={{ color: theme.textMuted, fontSize: type.body }}>
                  {tr('adminTenant.noRouter')}
                </Text>
              ) : (
                <View style={{ gap: space.sm }}>
                  {routers.map((r) => (
                    <Card key={r.id}>
                      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                        <Press onPress={() => setDiagRouterId(r.id)} style={{ flex: 1 }}>
                          <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                            {r.alias ?? r.identity}
                          </Text>
                          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                            {r.model ?? tr('adminTenant.unknownModel')} — {modeLabel(tr, r.mode)}
                          </Text>
                        </Press>
                        <Row style={{ gap: space.md, alignItems: 'center' }}>
                          <View
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 5,
                              backgroundColor: healthColor(theme, r.health),
                            }}
                          />
                          <Press
                            onPress={() => { setDeleteError(null); setRouterToDelete({ id: r.id, name: r.alias ?? r.identity }); }}
                            accessibilityLabel={tr('adminTenant.deleteRouter', { defaultValue: 'Supprimer le routeur' })}
                            hitSlop={8}
                          >
                            <Ionicons name="trash-outline" size={20} color={theme.danger} />
                          </Press>
                        </Row>
                      </Row>
                    </Card>
                  ))}
                </View>
              )}
            </FadeIn>

            <FadeIn delay={180}>
              <SectionTitle>{tr('adminTenant.recentInvoices', { count: t.invoices.length })}</SectionTitle>
              {t.invoices.length === 0 ? (
                <Text style={{ color: theme.textMuted, fontSize: type.body }}>
                  {tr('adminTenant.noInvoice')}
                </Text>
              ) : (
                <View style={{ gap: space.sm }}>
                  {t.invoices.map((inv) => (
                    <Card key={inv.id}>
                      <Row style={{ justifyContent: 'space-between' }}>
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                            {formatXof(inv.amount)}
                          </Text>
                          <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                            {inv.tier?.name ?? billingPeriodLabel(tr, inv.billingPeriod)} — {new Date(inv.createdAt).toLocaleDateString('fr-FR')}
                          </Text>
                        </View>
                        <Badge
                          label={paymentStatusLabel(tr, inv.status)}
                          tone={
                            inv.status === 'PAID'
                              ? 'success'
                              : inv.status === 'PENDING'
                                ? 'gold'
                                : 'danger'
                          }
                        />
                      </Row>
                      {/* Aucune action manuelle : une facture n'est activée que par le webhook SasPay confirmé. */}
                      <Text style={{ color: theme.textMuted, fontSize: type.caption, marginTop: space.sm }}>
                        {tr(`adminPayments.${invoicePaymentKey(inv.provider, inv.status)}`, { defaultValue: inv.status })}
                      </Text>
                    </Card>
                  ))}
                </View>
              )}
            </FadeIn>
          </>
        ) : null}
      </ScrollView>
      <BottomNav />

      <Modal visible={!!diagRouterId} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: withAlpha(theme.bg, 0.95), justifyContent: 'center', padding: space.xxl }}>
          <Card style={{ gap: space.md }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Title>{tr('adminTenant.diagnostics')}</Title>
              <Press onPress={() => setDiagRouterId(null)}>
                <Ionicons name="close" size={24} color={theme.text} />
              </Press>
            </Row>
            {diagQuery.isLoading ? (
              <Skeleton style={{ height: 120, borderRadius: radius.md }} />
            ) : diagQuery.isError ? (
              <Text style={{ color: theme.danger, fontSize: type.body }}>
                {errorMessage(diagQuery.error)}
              </Text>
            ) : diagQuery.data ? (
              <View style={{ gap: 4 }}>
                <Press
                  onPress={() => setDiagOpen((v) => !v)}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
                >
                  <Text style={{ color: theme.textMuted, fontSize: type.caption, fontWeight: '600' }}>
                    {tr('adminTenant.diagnosticsDetails')}
                  </Text>
                  <Ionicons
                    name={diagOpen ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={theme.textMuted}
                  />
                </Press>
                {diagOpen
                  ? Object.entries(diagQuery.data).map(([k, v]) => (
                      <Row key={k} style={{ justifyContent: 'space-between' }}>
                        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{k}</Text>
                        <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: '600' }}>
                          {String(v)}
                        </Text>
                      </Row>
                    ))
                  : null}
              </View>
            ) : null}
            {rebootToken ? (
              <Button
                title={tr('adminTenant.rebootConfirm')}
                variant="danger"
                onPress={() => { if (diagRouterId) rebootMutation.mutate(diagRouterId); }}
                loading={rebootMutation.isPending}
              />
            ) : (
              <Button
                title={tr('adminTenant.reboot')}
                variant="danger"
                onPress={() => { if (diagRouterId) enterDiagMutation.mutate(diagRouterId); }}
                loading={enterDiagMutation.isPending}
              />
            )}
          </Card>
        </View>
      </Modal>

      <Modal visible={showEditSub} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: withAlpha(theme.bg, 0.95), justifyContent: 'center', padding: space.xxl }}>
          <Card style={{ gap: space.lg }}>
            <Row style={{ justifyContent: 'space-between', marginBottom: space.sm }}>
              <Title>{tr('adminTenant.editSubscription')}</Title>
              <Press onPress={() => setShowEditSub(false)}>
                <Ionicons name="close" size={24} color={theme.text} />
              </Press>
            </Row>

            {editError ? <Banner tone="danger">{editError}</Banner> : null}

            <View style={{ gap: space.xs }}>
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{tr('adminTenant.planLabel')}</Text>
              <Row style={{ gap: space.sm }}>
                {(['FREE', 'PRO'] as const).map((p) => (
                  <TouchableOpacity
                    key={p}
                    onPress={() => setEditPlan(p)}
                    style={{
                      flex: 1,
                      paddingVertical: space.sm,
                      borderRadius: radius.md,
                      backgroundColor: editPlan === p ? theme.primary : theme.surface,
                      alignItems: 'center',
                    }}
                  >
                    <Text style={{ color: editPlan === p ? '#fff' : theme.text, fontWeight: '600' }}>{p}</Text>
                  </TouchableOpacity>
                ))}
              </Row>
            </View>

            {tiers.length > 0 ? (
              <View style={{ gap: space.xs }}>
                <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{tr('adminTenant.tier')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexDirection: 'row' }}>
                  <Row style={{ gap: space.sm }}>
                    {tiers.filter((ti) => ti.active).map((ti) => (
                      <TouchableOpacity
                        key={ti.id}
                        onPress={() => setEditTierId(editTierId === ti.id ? null : ti.id)}
                        style={{
                          paddingHorizontal: space.md,
                          paddingVertical: space.sm,
                          borderRadius: radius.md,
                          backgroundColor: editTierId === ti.id ? theme.primary : theme.surface,
                        }}
                      >
                        <Text style={{ color: editTierId === ti.id ? '#fff' : theme.text, fontSize: type.caption }}>
                          {ti.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </Row>
                </ScrollView>
              </View>
            ) : null}

            <OutlinedField
              label={tr('adminTenant.periodEnd')}
              value={editPeriodEnd}
              onChangeText={setEditPeriodEnd}
              placeholder="YYYY-MM-DD"
              keyboardType="numbers-and-punctuation"
            />

            <OutlinedField
              label={tr('adminTenant.routerOverride')}
              value={editRouterOverride}
              onChangeText={setEditRouterOverride}
              placeholder={tr('adminTenant.overridePlaceholder')}
              keyboardType="number-pad"
            />

            <OutlinedField
              label={tr('adminTenant.userOverride')}
              value={editUserOverride}
              onChangeText={setEditUserOverride}
              placeholder={tr('adminTenant.overridePlaceholder')}
              keyboardType="number-pad"
            />

            <Button
              title={tr('common.save')}
              onPress={submitEditSub}
              loading={patchMutation.isPending}
            />
          </Card>
        </View>
      </Modal>

      <Modal visible={purgeOpen} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: withAlpha(theme.bg, 0.95), justifyContent: 'center', padding: space.xxl }}>
          <Card style={{ gap: space.lg }}>
            <Row style={{ justifyContent: 'space-between', marginBottom: space.sm }}>
              <Title>{tr('adminTenant.purgeTitle', { defaultValue: 'Suppression définitive' })}</Title>
              <Press onPress={() => setPurgeOpen(false)} disabled={purgeMutation.isPending}>
                <Ionicons name="close" size={24} color={theme.text} />
              </Press>
            </Row>

            <Banner tone="danger">
              {tr('adminTenant.purgeWarning', {
                defaultValue:
                  'Cette action est IRRÉVERSIBLE : le compte, ses utilisateurs, routeurs, vouchers, factures et accès WireGuard seront définitivement supprimés.',
              })}
            </Banner>

            {purgeError ? <Banner tone="danger">{purgeError}</Banner> : null}

            {purgePreviewQuery.isLoading ? (
              <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
                {tr('adminTenant.purgePreviewLoading', { defaultValue: 'Calcul des données impactées…' })}
              </Text>
            ) : purgePreviewQuery.isError ? (
              <Banner tone="danger">
                {tr('adminTenant.purgePreviewError', { defaultValue: 'Aperçu des données indisponible.' })}
              </Banner>
            ) : purgePreviewQuery.data ? (
              <View style={{ gap: space.xs }}>
                <Text style={{ color: theme.text, fontWeight: '600', fontSize: type.body }}>
                  {tr('adminTenant.purgePreviewTotal', {
                    total: purgePreviewQuery.data.total,
                    defaultValue: `${purgePreviewQuery.data.total} ligne(s) seront supprimées`,
                  })}
                </Text>
                {Object.entries(purgePreviewQuery.data.counts)
                  .sort((a, b) => b[1] - a[1])
                  .map(([table, count]) => (
                    <Row key={table} style={{ justifyContent: 'space-between' }}>
                      <Text style={{ color: theme.textMuted, fontSize: type.caption }}>{table}</Text>
                      <Text style={{ color: theme.text, fontSize: type.caption, fontWeight: '600' }}>{count}</Text>
                    </Row>
                  ))}
              </View>
            ) : null}

            <OutlinedField
              label={tr('adminTenant.purgeConfirmLabel', {
                name: t?.name ?? '',
                defaultValue: `Tapez « ${t?.name ?? ''} » pour confirmer`,
              })}
              value={purgeName}
              onChangeText={setPurgeName}
              autoCapitalize="none"
            />

            <Button
              title={tr('adminTenant.purgeConfirm', { defaultValue: 'Supprimer définitivement' })}
              variant="danger"
              disabled={!t || purgeName.trim().toLowerCase() !== (t?.name ?? '').trim().toLowerCase()}
              loading={purgeMutation.isPending}
              onPress={() => purgeMutation.mutate()}
            />
          </Card>
        </View>
      </Modal>

      <ConfirmDialog
        visible={!!routerToDelete}
        icon="trash-outline"
        tone="danger"
        title={tr('adminTenant.deleteRouterTitle', { defaultValue: 'Supprimer ce routeur ?' })}
        message={tr('adminTenant.deleteRouterMessage', {
          name: routerToDelete?.name ?? '',
          defaultValue: `« ${routerToDelete?.name ?? ''} » et ses vouchers, sessions et accès WireGuard seront définitivement supprimés.`,
        })}
        confirmLabel={tr('adminTenant.deleteRouter', { defaultValue: 'Supprimer' })}
        banner={deleteError ? { tone: 'danger', text: deleteError } : null}
        busy={deleteRouterMutation.isPending}
        onConfirm={() => { if (routerToDelete) deleteRouterMutation.mutate(routerToDelete.id); }}
        onCancel={() => setRouterToDelete(null)}
      />

      <ConfirmDialog
        visible={cancelScheduleOpen}
        icon="refresh-outline"
        tone="primary"
        title={tr('adminTenant.cancelScheduleTitle', { defaultValue: 'Annuler la suppression planifiée ?' })}
        message={tr('adminTenant.cancelScheduleMessage', {
          defaultValue: 'Le compte sera réactivé et ne sera pas supprimé.',
        })}
        confirmLabel={tr('adminTenant.cancelScheduleConfirm', { defaultValue: 'Réintégrer le compte' })}
        busy={cancelScheduleMutation.isPending}
        onConfirm={() => cancelScheduleMutation.mutate()}
        onCancel={() => setCancelScheduleOpen(false)}
      />
    </View>
  );
}
