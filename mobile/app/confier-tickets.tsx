export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, extractErrorMessage, type HandoutReceipt } from '@/src/lib/api';
import { parseQuantity, rangeLabelKeys } from '@/src/lib/vendorCash';
import {
  Banner,
  Button,
  Card,
  ErrorState,
  Field,
  icon,
  Mono,
  Row,
  SectionTitle,
  SegmentedOption,
  Skeleton,
  space,
  type,
  useToast,
  weight,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';
import { AppHeader } from '@/src/components/AppHeader';
import { CASH_SUMMARY_KEY } from '@/src/components/cash/CashTab';

/**
 * Confier des tickets à un vendeur : qui, combien, confier.
 *
 * Les tickets sont pris au sommet de la pile (plus petits `seq` non confiés).
 * HYPOTHÈSE PORTANTE : l'exploitant coupe la liasse par le dessus, dans
 * l'ordre d'impression. Toute la justesse de l'imputation en dépend
 * (docs/CAISSE_RAPPROCHEMENT.md §10, A2-bis). C'est pourquoi l'écran impose
 * ensuite un écran de vérification des codes de début et de fin, qu'on ne peut
 * pas sauter, et garde la correction par plage accessible.
 */
export default function ConfierTicketsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const toast = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const { batchId, routerId } = useLocalSearchParams<{ batchId: string; routerId?: string }>();

  const [vendorId, setVendorId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('');
  const [receipt, setReceipt] = useState<HandoutReceipt | null>(null);
  const [fixing, setFixing] = useState(false);
  const [codeFrom, setCodeFrom] = useState('');
  const [codeTo, setCodeTo] = useState('');

  const distribution = useQuery({
    queryKey: ['vendor-cash', 'distribution', batchId],
    queryFn: () => api.vendorCash.distribution(batchId),
    enabled: Boolean(batchId),
  });
  const verifiers = useQuery({
    queryKey: ['ticket-verifiers'],
    queryFn: () => api.ticketVerifiers.list(),
  });

  const available = distribution.data?.unassignedCount ?? 0;
  const splittable = distribution.data?.splittable ?? false;
  const parsedQuantity = parseQuantity(quantity, available, splittable);

  const eligible = (verifiers.data?.items ?? []).filter(
    (v) =>
      v.status === 'ACTIVE' &&
      v.assignment !== null &&
      (!routerId || v.assignment.routerId === routerId),
  );

  const handOut = useMutation({
    // Réseau forcé, aucun renvoi automatique : un POST rejoué confierait deux
    // fois des tickets différents.
    networkMode: 'always',
    retry: false,
    mutationFn: () => {
      if (!vendorId) throw new Error(t('cash.handoutWho'));
      if (!parsedQuantity.ok) throw new Error(t(parsedQuantity.errorKey));
      return api.vendorCash.handOut(batchId, {
        vendorId,
        ...(parsedQuantity.value !== null ? { quantity: parsedQuantity.value } : {}),
      });
    },
    onSuccess: async (res) => {
      setReceipt(res);
      setCodeFrom(res.codeFrom ?? '');
      setCodeTo(res.codeTo ?? '');
      await qc.invalidateQueries({ queryKey: ['vendor-cash'] });
      await qc.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
    },
    onError: (err) => toast.error(extractErrorMessage(err)),
  });

  const fixRange = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: () => {
      if (!receipt) throw new Error(t('cash.errSave'));
      return api.vendorCash.fixRange(receipt.id, {
        codeFrom: codeFrom.trim(),
        codeTo: codeTo.trim(),
      });
    },
    onSuccess: async (res) => {
      setReceipt(res);
      setFixing(false);
      await qc.invalidateQueries({ queryKey: ['vendor-cash'] });
      await qc.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
    },
    onError: (err) => toast.error(extractErrorMessage(err)),
  });

  if (distribution.isLoading || verifiers.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.handoutTitle')} back />
        <View style={{ padding: space.lg }}>
          <Skeleton />
        </View>
      </View>
    );
  }

  if (distribution.isError || !distribution.data) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <AppHeader title={t('cash.handoutTitle')} back />
        <View style={{ padding: space.lg }}>
          <ErrorState
            message={t('cash.errLoad')}
            onRetry={() => distribution.refetch()}
            retrying={distribution.isRefetching}
          />
        </View>
      </View>
    );
  }

  // ─── Étape 2 : vérification de la liasse, impossible à sauter ───
  if (receipt) {
    const labels = rangeLabelKeys(receipt.seqFrom, receipt.seqTo);
    const vendorName =
      receipt.vendorName ?? eligible.find((v) => v.id === vendorId)?.name ?? '';
    return (
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: theme.bg }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <AppHeader title={t('cash.handoutTitle')} />
        <ScrollView
          contentContainerStyle={{ padding: space.lg, gap: space.md }}
          keyboardShouldPersistTaps="handled"
        >
          <Card>
            <Row style={{ justifyContent: 'flex-start', gap: space.sm }}>
              <Ionicons name="checkmark-circle" size={icon.md} color={theme.success} />
              <Text
                style={{
                  flex: 1,
                  color: theme.text,
                  fontSize: type.body,
                  fontWeight: weight.bold,
                }}
              >
                {t('cash.handoutConfirmTitle', {
                  count: receipt.quantity,
                  name: vendorName,
                })}
              </Text>
            </Row>

            <View style={{ gap: space.xs, marginTop: space.sm }}>
              <Mono>
                {t(labels.fromKey, { code: receipt.codeFrom ?? '', seq: receipt.seqFrom ?? '' })}
              </Mono>
              <Mono>
                {t(labels.toKey, { code: receipt.codeTo ?? '', seq: receipt.seqTo ?? '' })}
              </Mono>
            </View>

            {/* Le seul garde-fou contre une liasse coupée dans l'autre sens. */}
            <Banner tone="warning">{t('cash.handoutVerify')}</Banner>
          </Card>

          {fixing ? (
            <Card>
              <SectionTitle>{t('cash.handoutFixRange')}</SectionTitle>
              <Text style={{ color: theme.textMuted, fontSize: type.micro }}>
                {t('cash.handoutFixRangeHelp')}
              </Text>
              <Field
                label={t('cash.handoutFixRangeFrom')}
                value={codeFrom}
                onChangeText={setCodeFrom}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              <Field
                label={t('cash.handoutFixRangeTo')}
                value={codeTo}
                onChangeText={setCodeTo}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              <Button
                title={t('cash.handoutFixRange')}
                loading={fixRange.isPending}
                disabled={codeFrom.trim() === '' || codeTo.trim() === ''}
                onPress={() => fixRange.mutate()}
              />
            </Card>
          ) : null}

          <Button title={t('cash.handoutOk')} onPress={() => router.back()} />
          {!fixing ? (
            <Button
              title={t('cash.handoutFixRange')}
              variant="ghost"
              onPress={() => setFixing(true)}
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  // ─── Étape 1 : qui, combien ───
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <AppHeader title={t('cash.handoutTitle')} back />
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
          {t('cash.handoutRemaining', { count: available })}
        </Text>

        {!splittable && available > 0 ? (
          <Banner tone="warning">{t('cash.legacyBatchNotice')}</Banner>
        ) : null}

        <Card>
          <SectionTitle>{t('cash.handoutWho')}</SectionTitle>
          {eligible.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: type.caption }}>
              {t('cash.errNoVendorOnRouter')}
            </Text>
          ) : (
            eligible.map((v) => (
              <View key={v.id} style={{ marginBottom: space.sm }}>
                <SegmentedOption
                  active={vendorId === v.id}
                  onPress={() => setVendorId(v.id)}
                  title={v.name ?? v.email}
                  desc={v.name ? v.email : undefined}
                  icon="person-outline"
                />
              </View>
            ))
          )}
        </Card>

        <Card>
          <SectionTitle>{t('cash.handoutHowMany')}</SectionTitle>
          <Button
            title={t('cash.handoutAllRemaining', { count: available })}
            variant={quantity === '' ? 'primary' : 'ghost'}
            onPress={() => setQuantity('')}
          />
          {splittable ? (
            <Field
              value={quantity}
              onChangeText={(v) => setQuantity(v.replace(/[^0-9]/g, ''))}
              keyboardType="number-pad"
              inputMode="numeric"
              placeholder={String(available)}
              hint={t('cash.handoutOrderHint')}
              error={
                quantity !== '' && !parsedQuantity.ok
                  ? t(parsedQuantity.errorKey, { count: parsedQuantity.count ?? available })
                  : null
              }
            />
          ) : null}
        </Card>

        <Button
          title={t('cash.handOut')}
          loading={handOut.isPending}
          disabled={vendorId === null || !parsedQuantity.ok || available === 0}
          onPress={() => handOut.mutate()}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
