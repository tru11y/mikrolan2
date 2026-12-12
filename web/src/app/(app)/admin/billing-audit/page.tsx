'use client';

import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@/lib/api';
import { dateFr, xof } from '@/lib/format';
import { Badge, Card, EmptyState, ErrorBox, Loading, PageHeader } from '@/components/ui';
import { AdminGuard, Table, Td, Th, Tr } from '@/components/admin/primitives';

type ExpiredButActive = { id: string; tenantId: string; currentPeriodEnd: string; tenant: { name: string } };
type PaidWithoutPro = { id: string; tenantId: string; amount: number; paidAt: string };
type StalePending = { id: string; tenantId: string; amount: number; createdAt: string; tenant: { name: string } };
type BillingAudit = {
  expiredButActive: ExpiredButActive[];
  paidWithoutPro: PaidWithoutPro[];
  stalePending: StalePending[];
};

function Section({ title, hint, count, children }: { title: string; hint: string; count: number; children: React.ReactNode }) {
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <div>
          <div className="text-sm font-semibold text-fg">{title}</div>
          <div className="text-xs text-muted">{hint}</div>
        </div>
        <Badge tone={count > 0 ? 'danger' : 'success'}>{count}</Badge>
      </div>
      {count === 0 ? <EmptyState>Aucune anomalie.</EmptyState> : children}
    </Card>
  );
}

function BillingAuditInner() {
  const q = useQuery({
    queryKey: ['admin', 'billing-audit'],
    queryFn: () => apiGet<BillingAudit>('/admin/billing-audit'),
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message="Impossible de charger l'audit de facturation." />;
  const d = q.data!;

  return (
    <div className="space-y-5">
      <Section
        title="Abonnements PRO expirés mais encore actifs"
        hint="Période terminée alors que le statut reste ACTIF — relance ou suspension requise."
        count={d.expiredButActive.length}
      >
        <Table>
          <thead>
            <tr><Th>Compte</Th><Th>Fin de période</Th></tr>
          </thead>
          <tbody>
            {d.expiredButActive.map((r) => (
              <Tr key={r.id}><Td>{r.tenant.name}</Td><Td className="text-muted">{dateFr(r.currentPeriodEnd)}</Td></Tr>
            ))}
          </tbody>
        </Table>
      </Section>

      <Section
        title="Factures payées sans formule PRO"
        hint="Paiement encaissé (90 derniers jours) alors que l'abonnement n'est pas PRO."
        count={d.paidWithoutPro.length}
      >
        <Table>
          <thead>
            <tr><Th>Compte (tenant)</Th><Th>Montant</Th><Th>Payée le</Th></tr>
          </thead>
          <tbody>
            {d.paidWithoutPro.map((r) => (
              <Tr key={r.id}><Td className="font-mono text-xs">{r.tenantId}</Td><Td>{xof(r.amount)}</Td><Td className="text-muted">{dateFr(r.paidAt)}</Td></Tr>
            ))}
          </tbody>
        </Table>
      </Section>

      <Section
        title="Factures en attente anciennes"
        hint="Statut PENDING depuis plus de 90 jours — à relancer ou annuler."
        count={d.stalePending.length}
      >
        <Table>
          <thead>
            <tr><Th>Compte</Th><Th>Montant</Th><Th>Créée le</Th></tr>
          </thead>
          <tbody>
            {d.stalePending.map((r) => (
              <Tr key={r.id}><Td>{r.tenant.name}</Td><Td>{xof(r.amount)}</Td><Td className="text-muted">{dateFr(r.createdAt)}</Td></Tr>
            ))}
          </tbody>
        </Table>
      </Section>
    </div>
  );
}

export default function BillingAuditPage() {
  return (
    <AdminGuard roles={['SUPER_ADMIN']}>
      <PageHeader title="Audit de facturation" />
      <BillingAuditInner />
    </AdminGuard>
  );
}
