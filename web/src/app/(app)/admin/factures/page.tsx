'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@/lib/api';
import { dateFr, xof } from '@/lib/format';
import { billingPeriodLabel, paymentStatusLabel } from '@/lib/enumLabels';
import { Badge, EmptyState, ErrorBox, Loading, PageHeader } from '@/components/ui';
import { AdminGuard, Select, Table, Td, Th, Tr, statusTone } from '@/components/admin/primitives';
import type { AdminInvoice, Page } from '@/components/admin/types';

const STATUSES = ['', 'PENDING', 'PAID', 'FAILED', 'REFUNDED'] as const;

function FacturesInner() {
  const [status, setStatus] = useState('');

  const invoices = useQuery({
    queryKey: ['admin', 'invoices', status],
    queryFn: () =>
      apiGet<Page<AdminInvoice>>('/admin/invoices', { ...(status ? { status } : {}), limit: 50 }),
  });

  const items = invoices.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Factures"
        action={
          <div className="w-48">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{s === '' ? 'Tous les statuts' : paymentStatusLabel(s)}</option>
              ))}
            </Select>
          </div>
        }
      />

      {invoices.isLoading ? (
        <Loading />
      ) : invoices.error ? (
        <ErrorBox message="Impossible de charger les factures." />
      ) : items.length === 0 ? (
        <EmptyState>Aucune facture.</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Compte</Th>
              <Th>Montant</Th>
              <Th>Statut</Th>
              <Th>Formule</Th>
              <Th>Périodicité</Th>
              <Th>Note</Th>
              <Th>Créée le</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((inv) => (
              <Tr key={inv.id}>
                <Td>{inv.tenantName}</Td>
                <Td>{xof(inv.amount)}</Td>
                <Td><Badge tone={statusTone(inv.status)}>{paymentStatusLabel(inv.status)}</Badge></Td>
                <Td>{inv.tierName ?? '—'}</Td>
                <Td>{billingPeriodLabel(inv.billingPeriod)}</Td>
                <Td className="max-w-[16rem] truncate text-muted" >{inv.note ?? '—'}</Td>
                <Td className="text-muted">{dateFr(inv.createdAt)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

export default function AdminFacturesPage() {
  return (
    <AdminGuard roles={['SUPER_ADMIN']}>
      <FacturesInner />
    </AdminGuard>
  );
}
