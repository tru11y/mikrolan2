'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost, extractErrorMessage } from '@/lib/api';
import { dateFr, xof } from '@/lib/format';
import {
  billingPeriodLabel,
  healthLabel,
  modeLabel,
  paymentStatusLabel,
  planLabel,
  roleLabel,
  subscriptionStatusLabel,
  tenantStatusLabel,
} from '@/lib/enumLabels';
import { Badge, Button, Card, EmptyState, ErrorBox, Loading, PageHeader } from '@/components/ui';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import {
  AdminGuard,
  Modal,
  Select,
  Table,
  Td,
  Th,
  Tr,
  statusTone,
} from '@/components/admin/primitives';
import type {
  AdminTenantDetail,
  AdminTenantRouter,
  BillingPeriod,
  Page,
  SubscriptionPlan,
  TenantStatus,
  Tier,
} from '@/components/admin/types';

const DIAG_LABELS: Record<string, string> = {
  boardName: 'Modèle',
  rosVersion: 'Version RouterOS',
  uptime: 'Durée de fonctionnement',
  cpuPercent: 'CPU',
  cpuLoad: 'Charge CPU',
  memoryUsedMb: 'Mémoire utilisée (Mo)',
  memoryTotalMb: 'Mémoire totale (Mo)',
  sessionCount: 'Sessions actives',
  health: 'État',
  temperature: 'Température',
  voltage: 'Tension',
};

function diagLabel(key: string): string {
  if (DIAG_LABELS[key]) return DIAG_LABELS[key];
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function TenantDetailInner({ id }: { id: string }) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['admin', 'tenant', id],
    queryFn: () => apiGet<AdminTenantDetail>(`/admin/tenants/${id}`),
  });

  const routers = useQuery({
    queryKey: ['admin', 'tenant', id, 'routers'],
    queryFn: () => apiGet<Page<AdminTenantRouter>>(`/admin/tenants/${id}/routers`, { limit: 100 }),
  });

  const [subOpen, setSubOpen] = useState(false);
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'tenant', id] });
  };

  const statusMut = useMutation({
    mutationFn: (status: TenantStatus) => apiPatch(`/admin/tenants/${id}/status`, { status }),
    onSuccess: invalidate,
  });

  if (detail.isLoading) return <Loading />;
  if (detail.error || !detail.data) return <ErrorBox message="Compte introuvable." />;

  const t = detail.data;
  const sub = t.subscription;

  return (
    <div>
      <PageHeader
        title={t.name}
        action={
          <Link href="/admin/tenants" className="text-sm text-primary hover:underline">
            ← Comptes
          </Link>
        }
      />

      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Compte</h2>
            <Badge tone={statusTone(t.status)}>{tenantStatusLabel(t.status)}</Badge>
          </div>
          <dl className="space-y-1.5 text-sm">
            <Row label="Slug" value={t.slug} />
            <Row label="Créé le" value={dateFr(t.createdAt)} />
            <Row label="Routeurs" value={String(t._count.routers)} />
          </dl>
          <div className="mt-4 flex gap-2">
            {t.status === 'ACTIVE' ? (
              <Button
                variant="danger"
                loading={statusMut.isPending}
                onClick={() => statusMut.mutate('SUSPENDED')}
              >
                Suspendre
              </Button>
            ) : (
              <Button
                loading={statusMut.isPending}
                onClick={() => statusMut.mutate('ACTIVE')}
              >
                Réactiver
              </Button>
            )}
          </div>
          {statusMut.error && <div className="mt-2"><ErrorBox message={extractErrorMessage(statusMut.error)} /></div>}
        </Card>

        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Abonnement</h2>
            <Button variant="ghost" onClick={() => setSubOpen(true)}>Modifier</Button>
          </div>
          {sub ? (
            <dl className="space-y-1.5 text-sm">
              <Row label="Plan" value={<Badge tone={statusTone(sub.plan)}>{planLabel(sub.plan)}</Badge>} />
              <Row label="Statut" value={<Badge tone={statusTone(sub.status)}>{subscriptionStatusLabel(sub.status)}</Badge>} />
              <Row label="Formule" value={sub.tier ? `${sub.tier.name} · ${xof(sub.tier.monthlyXof)}/mois` : '—'} />
              <Row label="Périodicité" value={billingPeriodLabel(sub.billingPeriod)} />
              <Row label="Fin de période" value={dateFr(sub.currentPeriodEnd)} />
            </dl>
          ) : (
            <EmptyState>Aucun abonnement.</EmptyState>
          )}
        </Card>
      </div>

      <h2 className="mb-3 text-lg font-semibold">Utilisateurs</h2>
      {t.users.length === 0 ? (
        <EmptyState>Aucun utilisateur.</EmptyState>
      ) : (
        <div className="mb-6">
          <Table>
            <thead>
              <tr>
                <Th>Email</Th>
                <Th>Rôle</Th>
                <Th>Statut</Th>
                <Th>Dernière connexion</Th>
              </tr>
            </thead>
            <tbody>
              {t.users.map((u) => (
                <Tr key={u.id}>
                  <Td>
                    {u.email}
                    {u.name && <div className="text-xs text-muted">{u.name}</div>}
                  </Td>
                  <Td><Badge tone="muted">{roleLabel(u.role)}</Badge></Td>
                  <Td><Badge tone={statusTone(u.status)}>{tenantStatusLabel(u.status)}</Badge></Td>
                  <Td className="text-muted">{dateFr(u.lastLoginAt)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      <h2 className="mb-3 text-lg font-semibold">Routeurs</h2>
      {routers.isLoading ? (
        <Loading />
      ) : routers.error ? (
        <ErrorBox message="Impossible de charger les routeurs." />
      ) : (routers.data?.items.length ?? 0) === 0 ? (
        <EmptyState>Aucun routeur.</EmptyState>
      ) : (
        <div className="mb-6">
          <Table>
            <thead>
              <tr>
                <Th>Routeur</Th>
                <Th>Mode</Th>
                <Th>Santé</Th>
                <Th>Dernier contact</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {(routers.data?.items ?? []).map((r) => (
                <RouterRow key={r.id} tenantId={id} router={r} />
              ))}
            </tbody>
          </Table>
        </div>
      )}

      <h2 className="mb-3 text-lg font-semibold">Dernières factures</h2>
      {t.invoices.length === 0 ? (
        <EmptyState>Aucune facture.</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Montant</Th>
              <Th>Statut</Th>
              <Th>Formule</Th>
              <Th>Périodicité</Th>
              <Th>Créée le</Th>
              <Th>Payée le</Th>
            </tr>
          </thead>
          <tbody>
            {t.invoices.map((inv) => (
              <Tr key={inv.id}>
                <Td>{xof(inv.amount)}</Td>
                <Td><Badge tone={statusTone(inv.status)}>{paymentStatusLabel(inv.status)}</Badge></Td>
                <Td>{inv.tier?.name ?? '—'}</Td>
                <Td>{billingPeriodLabel(inv.billingPeriod)}</Td>
                <Td className="text-muted">{dateFr(inv.createdAt)}</Td>
                <Td className="text-muted">{dateFr(inv.paidAt)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}

      <SubscriptionModal
        open={subOpen}
        tenantId={id}
        current={sub}
        onClose={() => setSubOpen(false)}
        onDone={() => {
          setSubOpen(false);
          invalidate();
        }}
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right text-fg">{value}</dd>
    </div>
  );
}

type DiagCheckStatus = 'OK' | 'WARN' | 'FAIL' | 'SKIP';
type DiagFixOutcome = 'FIXED' | 'FAILED' | 'NOT_ATTEMPTED' | 'NOT_FIXABLE';
interface DiagCheck {
  id: string;
  label: string;
  status: DiagCheckStatus;
  detail: string;
  remedy?: string;
  fixable: boolean;
  fixOutcome?: DiagFixOutcome;
}
interface DiagReport {
  routerId: string;
  tenant: string;
  routerLabel: string;
  wgIp: string | null;
  generatedAt: string;
  verdict: 'HEALTHY' | 'ISSUES' | 'CRITICAL';
  checks: DiagCheck[];
  autoFixRan: boolean;
  resolved: boolean;
}

const DIAG_STATUS_UI: Record<DiagCheckStatus, { label: string; cls: string }> = {
  OK: { label: 'OK', cls: 'text-success' },
  WARN: { label: 'À surveiller', cls: 'text-warning' },
  FAIL: { label: 'Échec', cls: 'text-danger' },
  SKIP: { label: 'Ignoré', cls: 'text-muted' },
};
const DIAG_FIX_UI: Record<DiagFixOutcome, string> = {
  FIXED: 'réparé',
  FAILED: 'réparation échouée',
  NOT_ATTEMPTED: 'non tenté',
  NOT_FIXABLE: 'non réparable auto',
};
const DIAG_VERDICT_UI: Record<DiagReport['verdict'], { label: string; cls: string }> = {
  HEALTHY: { label: 'Tout est OK', cls: 'text-success' },
  ISSUES: { label: 'Points à surveiller', cls: 'text-warning' },
  CRITICAL: { label: 'Problème(s) bloquant(s)', cls: 'text-danger' },
};

function RouterDoctor({ tenantId, router }: { tenantId: string; router: AdminTenantRouter }) {
  const [report, setReport] = useState<DiagReport | null>(null);
  const [confirmFix, setConfirmFix] = useState(false);

  const diagnose = useMutation({
    mutationFn: () => apiGet<DiagReport>(`/admin/tenants/${tenantId}/routers/${router.id}/diagnose`),
    onSuccess: (r) => setReport(r),
  });
  const autoFix = useMutation({
    mutationFn: () => apiPost<DiagReport>(`/admin/tenants/${tenantId}/routers/${router.id}/auto-fix`),
    onSuccess: (r) => {
      setReport(r);
      setConfirmFix(false);
    },
  });

  const busy = diagnose.isPending || autoFix.isPending;
  const err = diagnose.error ?? autoFix.error;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium text-fg">
          Auto-diagnostic — {router.alias || router.identity}
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" loading={diagnose.isPending} onClick={() => diagnose.mutate()}>
            {report ? 'Relancer' : 'Lancer le diagnostic'}
          </Button>
          {report && report.verdict !== 'HEALTHY' && (
            <Button variant="primary" loading={autoFix.isPending} onClick={() => setConfirmFix(true)}>
              Réparer automatiquement
            </Button>
          )}
        </div>
      </div>

      {err && <ErrorBox message={extractErrorMessage(err)} />}

      {report && (
        <>
          {report.resolved ? (
            <div
              className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-success"
              role="status"
            >
              ✓ Problème résolu — tous les contrôles sont au vert.
            </div>
          ) : (
            <div className={`text-sm font-medium ${DIAG_VERDICT_UI[report.verdict].cls}`}>
              Verdict : {DIAG_VERDICT_UI[report.verdict].label}
              {report.autoFixRan && report.verdict !== 'HEALTHY' && ' (après tentative de réparation)'}
            </div>
          )}

          <ul className="space-y-1">
            {report.checks.map((c) => {
              const ui = DIAG_STATUS_UI[c.status];
              return (
                <li key={c.id} className="rounded-md bg-surface2 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-fg">{c.label}</span>
                    <span className={`shrink-0 font-semibold ${ui.cls}`} aria-label={`statut ${ui.label}`}>
                      {ui.label}
                      {c.fixOutcome ? ` · ${DIAG_FIX_UI[c.fixOutcome]}` : ''}
                    </span>
                  </div>
                  <div className="mt-0.5 text-muted">{c.detail}</div>
                  {c.remedy && c.status !== 'OK' && (
                    <div className="mt-0.5 text-muted">→ {c.remedy}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {report.wgIp && (
            <div className="text-[11px] text-muted">
              Tunnel {report.wgIp} · généré {dateFr(report.generatedAt)}
            </div>
          )}
        </>
      )}

      {!report && !busy && (
        <div className="text-xs text-muted">
          Lance une batterie de contrôles (abonnement, tunnel, API RouterOS, ports, hotspot) et propose une
          réparation automatique des défauts corrigeables.
        </div>
      )}

      <ConfirmDialog
        open={confirmFix}
        title="Réparer automatiquement"
        message={
          <>
            Tenter la réparation automatique de «{' '}
            <span className="text-fg">{router.alias || router.identity}</span> » ? Des changements non
            destructifs peuvent être appliqués sur le routeur du client (re-provision WireGuard, correction
            de port, réactivation du service SSH).
          </>
        }
        confirmLabel="Réparer"
        loading={autoFix.isPending}
        error={autoFix.error ? extractErrorMessage(autoFix.error) : null}
        onConfirm={() => autoFix.mutate()}
        onCancel={() => setConfirmFix(false)}
      />
    </div>
  );
}

function RouterRow({ tenantId, router }: { tenantId: string; router: AdminTenantRouter }) {
  const [diagOpen, setDiagOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [confirmReboot, setConfirmReboot] = useState(false);
  const diag = useQuery({
    queryKey: ['admin', 'router-diag', tenantId, router.id],
    queryFn: () => apiGet<Record<string, string>>(`/admin/tenants/${tenantId}/routers/${router.id}/diagnostics`),
    enabled: diagOpen,
  });

  const reboot = useMutation({
    mutationFn: async () => {
      const token = await apiPost<{ confirmToken: string; expiresInSeconds: number }>(
        `/admin/tenants/${tenantId}/routers/${router.id}/enter-diagnostic`,
      );
      return apiPost(`/admin/tenants/${tenantId}/routers/${router.id}/reboot`, {
        confirmToken: token.confirmToken,
      });
    },
    onSuccess: () => setConfirmReboot(false),
  });

  return (
    <>
      <Tr>
        <Td>
          {router.alias || router.identity}
          <div className="text-xs text-muted">{router.model ?? '—'}</div>
        </Td>
        <Td><Badge tone="muted">{modeLabel(router.mode)}</Badge></Td>
        <Td><Badge tone={statusTone(router.health)}>{healthLabel(router.health)}</Badge></Td>
        <Td className="text-muted">{dateFr(router.lastHeartbeat)}</Td>
        <Td className="text-right">
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDiagOpen(true)}>Diagnostics</Button>
            <Button variant="ghost" onClick={() => setDoctorOpen((v) => !v)}>Auto-diagnostic</Button>
            <Button variant="danger" loading={reboot.isPending} onClick={() => setConfirmReboot(true)}>
              Redémarrer
            </Button>
          </div>
          <ConfirmDialog
            open={confirmReboot}
            title="Redémarrer le routeur"
            message={
              <>
                Redémarrer « <span className="text-fg">{router.alias || router.identity}</span> » ? Les
                sessions en cours seront interrompues.
              </>
            }
            confirmLabel="Redémarrer"
            loading={reboot.isPending}
            error={reboot.error ? extractErrorMessage(reboot.error) : null}
            onConfirm={() => reboot.mutate()}
            onCancel={() => setConfirmReboot(false)}
          />
          {reboot.isSuccess && <div className="mt-1 text-xs text-success">Redémarrage demandé.</div>}
          {reboot.error && <div className="mt-1 text-xs text-danger">{extractErrorMessage(reboot.error)}</div>}
        </Td>
      </Tr>
      {diagOpen && (
        <tr>
          <td colSpan={5} className="border-b border-border/60 bg-surface2 px-4 py-3">
            {diag.isLoading ? (
              <Loading />
            ) : diag.error ? (
              <ErrorBox message="Diagnostics indisponibles." />
            ) : (
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
                {Object.entries(diag.data ?? {}).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2">
                    <span className="text-muted">{diagLabel(k)}</span>
                    <span className="text-fg">{v}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2 text-right">
              <Button variant="ghost" onClick={() => setDiagOpen(false)}>Fermer</Button>
            </div>
          </td>
        </tr>
      )}
      {doctorOpen && (
        <tr>
          <td colSpan={5} className="border-b border-border/60 bg-surface2 px-4 py-3">
            <RouterDoctor tenantId={tenantId} router={router} />
            <div className="mt-2 text-right">
              <Button variant="ghost" onClick={() => setDoctorOpen(false)}>Fermer</Button>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function SubscriptionModal({
  open,
  tenantId,
  current,
  onClose,
  onDone,
}: {
  open: boolean;
  tenantId: string;
  current: AdminTenantDetail['subscription'];
  onClose: () => void;
  onDone: () => void;
}) {
  const [plan, setPlan] = useState<SubscriptionPlan>(current?.plan ?? 'FREE');
  const [status, setStatus] = useState(current?.status ?? 'ACTIVE');
  const [billingPeriod, setBillingPeriod] = useState<BillingPeriod>(current?.billingPeriod ?? 'MONTHLY');

  const tiers = useQuery({
    queryKey: ['admin', 'tiers'],
    queryFn: () => apiGet<Tier[]>('/admin/tiers'),
    enabled: open,
  });
  const tierList = tiers.data ?? [];
  const [tierId, setTierId] = useState('');

  useEffect(() => {
    if (!open) return;
    const match = current?.tier ? tierList.find((t) => t.key === current.tier!.key) : undefined;
    setTierId(match?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, current, tiers.data]);

  const mut = useMutation({
    mutationFn: () =>
      apiPatch(`/admin/tenants/${tenantId}/subscription`, {
        plan,
        status: status as 'ACTIVE' | 'PAST_DUE' | 'CANCELED',
        billingPeriod,
        ...(plan === 'PRO' ? { tierId } : {}),
      }),
    onSuccess: onDone,
  });

  return (
    <Modal open={open} title="Modifier l'abonnement" onClose={onClose}>
      <div className="space-y-4">
        <Select label="Plan" value={plan} onChange={(e) => setPlan(e.target.value as SubscriptionPlan)}>
          <option value="FREE">{planLabel('FREE')}</option>
          <option value="PRO">{planLabel('PRO')}</option>
        </Select>
        {plan === 'PRO' && (
          <Select label="Formule" value={tierId} onChange={(e) => setTierId(e.target.value)}>
            <option value="">— Choisir une formule —</option>
            {tierList
              .filter((t) => t.active || t.id === tierId)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {xof(t.monthlyXof)}/mois{t.active ? '' : ' (archivée)'}
                </option>
              ))}
          </Select>
        )}
        <Select label="Statut" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="ACTIVE">{subscriptionStatusLabel('ACTIVE')}</option>
          <option value="PAST_DUE">{subscriptionStatusLabel('PAST_DUE')}</option>
          <option value="CANCELED">{subscriptionStatusLabel('CANCELED')}</option>
        </Select>
        <Select
          label="Périodicité"
          value={billingPeriod}
          onChange={(e) => setBillingPeriod(e.target.value as BillingPeriod)}
        >
          <option value="MONTHLY">Mensuel</option>
          <option value="ANNUAL">Annuel</option>
        </Select>
        {mut.error && <ErrorBox message={extractErrorMessage(mut.error)} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button loading={mut.isPending} disabled={plan === 'PRO' && !tierId} onClick={() => mut.mutate()}>Enregistrer</Button>
        </div>
      </div>
    </Modal>
  );
}

export default function AdminTenantDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  return (
    <AdminGuard roles={['SUPER_ADMIN']}>
      <TenantDetailInner id={id} />
    </AdminGuard>
  );
}
