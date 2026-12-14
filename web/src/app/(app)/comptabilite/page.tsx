'use client';

import { useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { apiGet } from '@/lib/api';
import { dateFr, xof } from '@/lib/format';
import { dataQualityLabel, invoiceStatusLabel } from '@/lib/enumLabels';
import { Badge, Button, Card, EmptyState, ErrorBox, Loading, PageHeader, Stat } from '@/components/ui';
import { Table, Td, Th, Tr } from '@/components/admin/primitives';
import { BarChart } from '@/components/analytics/charts';

type DataQuality = 'EXACT' | 'ESTIMATED' | 'MIXED' | 'INCOMPLETE' | 'NO_DATA';

type RevenueByPeriodItem = {
  month: string;
  year: number;
  monthNum: number;
  totalXof: number;
  transactionCount: number;
  exactXof: number;
  estimatedXof: number;
  unknownSalesCount: number;
  invalidSourceCount: number;
  dataQuality: DataQuality;
};

type RevenueByRouterItem = {
  routerId: string;
  routerName: string;
  totalXof: number;
  transactionCount: number;
  exactXof: number;
  estimatedXof: number;
  unknownSalesCount: number;
  invalidSourceCount: number;
  dataQuality: DataQuality;
};

type InvoiceStatus = 'DRAFT' | 'SENT' | 'PAID' | 'OVERDUE' | 'FAILED' | 'REFUNDED';
type InvoiceItem = {
  id: string;
  number: string;
  status: InvoiceStatus;
  subtotalXof: number;
  taxXof: number;
  totalXof: number;
  periodStart: string;
  periodEnd: string;
  dueDate: string | null;
  createdAt: string;
};
type InvoicesPage = { items: InvoiceItem[]; total: number; page: number; limit: number };

const QUALITY_TONE: Record<DataQuality, 'success' | 'warning' | 'muted'> = {
  EXACT: 'success',
  ESTIMATED: 'warning',
  MIXED: 'warning',
  INCOMPLETE: 'warning',
  NO_DATA: 'muted',
};

const INVOICE_TONE: Record<InvoiceStatus, 'success' | 'warning' | 'danger' | 'muted'> = {
  PAID: 'success',
  OVERDUE: 'danger',
  FAILED: 'danger',
  REFUNDED: 'muted',
  SENT: 'warning',
  DRAFT: 'muted',
};

function RevenueByPeriod() {
  const q = useQuery({
    queryKey: ['accounting', 'revenue', 'by-period', 12],
    queryFn: () => apiGet<RevenueByPeriodItem[]>('/accounting/revenue/by-period', { months: 12 }),
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message="Impossible de charger le revenu par période." />;
  const items = q.data ?? [];
  if (items.length === 0) return <EmptyState>Aucune vente sur la période.</EmptyState>;

  const totalXof = items.reduce((s, i) => s + i.totalXof, 0);
  const totalTx = items.reduce((s, i) => s + i.transactionCount, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Stat label="Revenu total (12 mois)" value={xof(totalXof)} sub={`${totalTx} transaction${totalTx > 1 ? 's' : ''}`} />
        <Stat label="Meilleur mois" value={xof(Math.max(...items.map((i) => i.totalXof)))} />
      </div>
      <Card>
        <div className="mb-3 text-sm font-semibold text-fg">Revenu par mois</div>
        <BarChart
          data={items.map((i) => ({ label: i.month.slice(0, 3), value: i.totalXof }))}
          ariaLabel="Revenu mensuel en FCFA sur les douze derniers mois"
          formatValue={xof}
          maxLabels={12}
        />
      </Card>
      <Table>
        <thead>
          <tr>
            <Th>Mois</Th>
            <Th>Revenu</Th>
            <Th>Transactions</Th>
            <Th>Fiabilité</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <Tr key={`${i.year}-${i.monthNum}`}>
              <Td>{i.month} {i.year}</Td>
              <Td>{xof(i.totalXof)}</Td>
              <Td className="text-muted">{i.transactionCount}</Td>
              <Td><Badge tone={QUALITY_TONE[i.dataQuality]}>{dataQualityLabel(i.dataQuality)}</Badge></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function RevenueByRouter() {
  const q = useQuery({
    queryKey: ['accounting', 'revenue', 'by-router'],
    queryFn: () => apiGet<RevenueByRouterItem[]>('/accounting/revenue/by-router'),
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message="Impossible de charger le revenu par routeur." />;
  const items = q.data ?? [];
  if (items.length === 0) return <EmptyState>Aucune vente par routeur.</EmptyState>;

  return (
    <Table>
      <thead>
        <tr>
          <Th>Routeur</Th>
          <Th>Revenu</Th>
          <Th>Transactions</Th>
          <Th>Fiabilité</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((i) => (
          <Tr key={i.routerId}>
            <Td>{i.routerName}</Td>
            <Td>{xof(i.totalXof)}</Td>
            <Td className="text-muted">{i.transactionCount}</Td>
            <Td><Badge tone={QUALITY_TONE[i.dataQuality]}>{dataQualityLabel(i.dataQuality)}</Badge></Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

const PAGE_SIZE = 20;

function Invoices() {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['accounting', 'invoices', page],
    queryFn: () => apiGet<InvoicesPage>('/accounting/invoices', { page, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox message="Impossible de charger les factures." />;
  const data = q.data;
  const items = data?.items ?? [];
  if (items.length === 0 && page === 1) return <EmptyState>Aucune facture.</EmptyState>;

  const total = data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <Table>
        <thead>
          <tr>
            <Th>Facture</Th>
            <Th>Statut</Th>
            <Th>Montant</Th>
            <Th>Période</Th>
            <Th>Créée le</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((inv) => (
            <Tr key={inv.id}>
              <Td>{inv.number}</Td>
              <Td><Badge tone={INVOICE_TONE[inv.status]}>{invoiceStatusLabel(inv.status)}</Badge></Td>
              <Td>{xof(inv.totalXof)}</Td>
              <Td className="text-muted">{dateFr(inv.periodStart)} — {dateFr(inv.periodEnd)}</Td>
              <Td className="text-muted">{dateFr(inv.createdAt)}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted">Page {page} / {lastPage} · {total} facture{total > 1 ? 's' : ''}</span>
        <div className="flex gap-2">
          <Button variant="ghost" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Précédent</Button>
          <Button variant="ghost" disabled={page >= lastPage} onClick={() => setPage((p) => p + 1)}>Suivant</Button>
        </div>
      </div>
    </div>
  );
}

const TABS = [
  { key: 'periode', label: 'Par période' },
  { key: 'routeur', label: 'Par routeur' },
  { key: 'factures', label: 'Factures' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export default function ComptabilitePage() {
  const [tab, setTab] = useState<TabKey>('periode');

  return (
    <div>
      <PageHeader
        title="Comptabilité"
        action={
          <div className="flex gap-1 rounded-xl border border-border bg-surface p-1" role="tablist" aria-label="Vue comptable">
            {TABS.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${tab === t.key ? 'bg-primary/15 text-primary' : 'text-fg/80 hover:bg-surface2'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        }
      />
      {tab === 'periode' && <RevenueByPeriod />}
      {tab === 'routeur' && <RevenueByRouter />}
      {tab === 'factures' && <Invoices />}
    </div>
  );
}
