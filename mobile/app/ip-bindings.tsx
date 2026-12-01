export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  extractErrorMessage,
  type IpBinding,
  type IpBindingType,
  type LiveSession,
} from '@/src/lib/api';
import {
  listIpBindingsLan,
  addIpBindingLan,
  updateIpBindingLan,
  removeIpBindingLan,
  listActiveLan,
} from '@/src/services/mikrotik-lan/hotspotLan';
import { getLocalCredentials } from '@/src/lib/router-credentials';
import { verifiedLanCreds } from '@/src/lib/lanRouting';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorState,
  Field,
  Label,
  Mono,
  Press,
  Row,
  SkeletonCard,
  space,
  Subtitle,
  Title,
  withAlpha,
} from '@/src/components/ui';
import { useTheme, type ThemeColors } from '@/src/providers/theme-provider';
import { BottomNav, useBottomNavHeight } from '@/src/components/BottomNav';
import { AppHeader } from '@/src/components/AppHeader';

const MAC_RE = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

const TYPE_META_KEYS: Record<IpBindingType, { key: string }> = {
  bypassed: { key: 'ipBindings.authorized' },
  blocked: { key: 'ipBindings.blocked' },
  regular: { key: 'ipBindings.standard' },
};

// Color derived from the ACTIVE theme (not darkColors) so badges/dots stay
// legible in light mode too.
function typeColor(theme: ThemeColors, type: IpBindingType): string {
  switch (type) {
    case 'bypassed':
      return theme.success;
    case 'blocked':
      return theme.danger;
    case 'regular':
      return theme.textMuted;
  }
}

function TypeDot({ type }: { type: IpBindingType }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 10,
        height: 10,
        borderRadius: 5,
        backgroundColor: typeColor(theme, type),
      }}
    />
  );
}

async function lanCreds(routerId: string) {
  return verifiedLanCreds(routerId);
}

export default function IpBindingsScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const navHeight = useBottomNavHeight();
  const { routerId } = useLocalSearchParams<{ routerId: string }>();
  const qc = useQueryClient();

  const bindingsQuery = useQuery({
    queryKey: ['ip-bindings', routerId],
    queryFn: async (): Promise<IpBinding[]> => {
      const creds = await lanCreds(routerId);
      if (creds) return listIpBindingsLan(creds);
      return api.routers.listIpBindings(routerId);
    },
    enabled: Boolean(routerId),
    placeholderData: keepPreviousData,
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [type, setType] = useState<IpBindingType>('bypassed');
  const [mac, setMac] = useState('');
  const [ip, setIp] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scanOpen, setScanOpen] = useState(false);
  const sessionsQuery = useQuery({
    queryKey: ['sessions', routerId],
    queryFn: async (): Promise<LiveSession[]> => {
      const creds = await lanCreds(routerId);
      if (creds) return listActiveLan(creds);
      return api.routers.listSessions(routerId);
    },
    enabled: Boolean(routerId) && scanOpen,
  });

  function resetForm() {
    setEditingId(null);
    setType('bypassed');
    setMac('');
    setIp('');
    setComment('');
    setError(null);
  }

  function openEdit(b: IpBinding) {
    setEditingId(b.id);
    setType(b.type);
    setMac(b.macAddress);
    setIp(b.ipAddress ?? '');
    setComment(b.comment ?? '');
    setError(null);
    setFormOpen(true);
  }

  function pickSession(s: LiveSession) {
    if (s.macAddress) setMac(s.macAddress);
    if (s.ipAddress) setIp(s.ipAddress);
    setComment(s.user || '');
    setScanOpen(false);
  }

  async function save() {
    setError(null);
    if (!MAC_RE.test(mac.trim())) {
      setError(t('ipBindings.macInvalid'));
      return;
    }
    if (ip.trim() && !IP_RE.test(ip.trim())) {
      setError(t('ipBindings.ipInvalid'));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        macAddress: mac.trim(),
        ipAddress: ip.trim() || undefined,
        type,
        comment: comment.trim() || undefined,
      };
      const creds = await lanCreds(routerId);
      if (editingId) {
        if (creds) {
          await updateIpBindingLan(creds, editingId, payload);
        } else {
          await api.routers.updateIpBinding(routerId, editingId, payload);
        }
      } else if (creds) {
        await addIpBindingLan(creds, payload);
      } else {
        await api.routers.addIpBinding(routerId, payload);
      }
      resetForm();
      setFormOpen(false);
      await qc.invalidateQueries({ queryKey: ['ip-bindings', routerId] });
    } catch (e) {
      setError(extractErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const [pendingDelete, setPendingDelete] = useState<IpBinding | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  async function remove(bindingId: string) {
    setRemoveBusy(true);
    try {
      const creds = await lanCreds(routerId);
      if (creds) {
        await removeIpBindingLan(creds, bindingId);
      } else {
        await api.routers.removeIpBinding(routerId, bindingId);
      }
      await qc.invalidateQueries({ queryKey: ['ip-bindings', routerId] });
      setPendingDelete(null);
    } catch (e) {
      setError(extractErrorMessage(e));
      setPendingDelete(null);
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader title={t('ipBindings.screenTitle')} back />
      <ScrollView
        contentContainerStyle={{ gap: space.lg, padding: space.lg, paddingBottom: navHeight }}
      >
        <Row style={{ alignItems: 'flex-start' }}>
          <View style={{ flex: 1, paddingRight: 12 }}>
                        <Subtitle>
              {t('ipBindings.subtitle')}
            </Subtitle>
          </View>
          <Press
            accessibilityLabel={t('ipBindings.authorizeDevice')}
            onPress={() => {
              resetForm();
              setFormOpen(true);
            }}
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              backgroundColor: theme.primary,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="add" size={22} color={theme.primaryText} />
          </Press>
        </Row>

        {error ? <Banner tone="danger">{error}</Banner> : null}

        {bindingsQuery.isLoading ? (
          <View style={{ gap: 12 }}>
            <SkeletonCard />
            <SkeletonCard />
          </View>
        ) : bindingsQuery.isError ? (
          <ErrorState
            message={extractErrorMessage(bindingsQuery.error)}
            onRetry={() => bindingsQuery.refetch()}
            retrying={bindingsQuery.isRefetching}
          />
        ) : !bindingsQuery.data?.length ? (
          <Empty icon="shield-outline" text={t('ipBindings.noBinding')} />
        ) : (
          <View style={{ gap: 12 }}>
            {bindingsQuery.data.map((b) => (
              <Card key={b.id} style={{ gap: 10 }}>
                <Row>
                  <Row style={{ gap: 8, justifyContent: 'flex-start', flex: 1 }}>
                    <TypeDot type={b.type} />
                    <Text
                      style={{ color: theme.text, fontWeight: '700', fontSize: 14 }}
                      numberOfLines={1}
                    >
                      {b.comment || t('ipBindings.noComment')}
                    </Text>
                  </Row>
                  <View
                    style={{
                      borderWidth: 1,
                      borderColor: withAlpha(typeColor(theme, b.type), 0.33),
                      backgroundColor: withAlpha(typeColor(theme, b.type), 0.09),
                      borderRadius: 999,
                      paddingHorizontal: 10,
                      paddingVertical: 3,
                    }}
                  >
                    <Text
                      style={{
                        color: typeColor(theme, b.type),
                        fontSize: 10,
                        fontWeight: '700',
                      }}
                    >
                      {t(TYPE_META_KEYS[b.type].key)}
                    </Text>
                  </View>
                </Row>

                <View
                  style={{
                    backgroundColor: theme.surfaceAlt,
                    borderRadius: 12,
                    padding: 10,
                    gap: 3,
                  }}
                >
                  <Mono style={{ color: theme.text, fontSize: 13 }}>
                    MAC: <Mono style={{ color: theme.primaryMuted }}>{b.macAddress}</Mono>
                  </Mono>
                  {b.ipAddress ? (
                    <Mono style={{ color: theme.textMuted, fontSize: 12 }}>
                      {t('ipBindings.fixedIp')}: <Mono style={{ color: theme.text }}>{b.ipAddress}</Mono>
                    </Mono>
                  ) : null}
                  {b.server ? (
                    <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                      {t('ipBindings.server')}: <Text style={{ color: theme.text }}>{b.server}</Text>
                    </Text>
                  ) : null}
                </View>

                <Row style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <Press
                    accessibilityLabel={t('common.edit')}
                    onPress={() => openEdit(b)}
                    hitSlop={8}
                    style={{
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: withAlpha(theme.primary, 0.09),
                    }}
                  >
                    <Ionicons name="create-outline" size={16} color={theme.primary} />
                  </Press>
                  <Press
                    accessibilityLabel={t('common.delete')}
                    onPress={() => setPendingDelete(b)}
                    hitSlop={8}
                    style={{
                      padding: 6,
                      borderRadius: 8,
                      backgroundColor: withAlpha(theme.danger, 0.09),
                    }}
                  >
                    <Ionicons name="trash-outline" size={16} color={theme.danger} />
                  </Press>
                </Row>
              </Card>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Modal: Nouveau IP Binding */}
      {formOpen ? (
        <View
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#000000cc',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <View
            style={{
              width: '100%',
              maxWidth: 400,
              backgroundColor: theme.surface,
              borderRadius: 16,
              padding: 20,
              gap: 14,
            }}
          >
            <Row>
              <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 }}>
                {editingId ? t('ipBindings.editBinding') : t('ipBindings.newBinding')}
              </Text>
              <Press onPress={() => setFormOpen(false)} hitSlop={8}>
                <Ionicons name="close" size={20} color={theme.textMuted} />
              </Press>
            </Row>

            <View>
              <Label>{t('ipBindings.bindingType')}</Label>
              <Row style={{ gap: 8 }}>
                {(['bypassed', 'blocked', 'regular'] as IpBindingType[]).map((bt) => {
                  const active = bt === type;
                  return (
                    <Press
                      key={bt}
                      onPress={() => setType(bt)}
                      style={{
                        flex: 1,
                        paddingVertical: 10,
                        borderRadius: 10,
                        alignItems: 'center',
                        borderWidth: 1,
                        borderColor: active ? typeColor(theme, bt) : theme.border,
                        backgroundColor: active
                          ? withAlpha(typeColor(theme, bt), 0.09)
                          : theme.surfaceAlt,
                      }}
                    >
                      <Text
                        style={{
                          color: active ? typeColor(theme, bt) : theme.textMuted,
                          fontSize: 11,
                          fontWeight: '700',
                        }}
                      >
                        {t(TYPE_META_KEYS[bt].key)}
                      </Text>
                    </Press>
                  );
                })}
              </Row>
            </View>

            <View>
              <Row>
                <Label>{t('ipBindings.macAddress')}</Label>
              </Row>
              <Row style={{ gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Field
                    value={mac}
                    onChangeText={setMac}
                    placeholder="00:11:22:33:44:55"
                    autoCapitalize="characters"
                  />
                </View>
                <Press
                  accessibilityLabel={t('ipBindings.chooseDevice')}
                  onPress={() => setScanOpen(true)}
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    backgroundColor: theme.primary,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name="search" size={18} color={theme.primaryText} />
                </Press>
              </Row>
            </View>

            <Field
              label={t('ipBindings.ipOptional')}
              value={ip}
              onChangeText={setIp}
              placeholder="10.10.10.150"
              autoCapitalize="none"
            />

            <Field
              label={t('ipBindings.commentLabel')}
              value={comment}
              onChangeText={setComment}
              placeholder={t('ipBindings.commentPlaceholder')}
            />

            <Row style={{ gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('common.cancel')}
                  variant="ghost"
                  onPress={() => setFormOpen(false)}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button title={editingId ? t('common.modify') : t('common.save')} onPress={save} loading={busy} />
              </View>
            </Row>
          </View>
        </View>
      ) : null}

      {/* Bottom sheet: appareils connectés (sessions live réelles) */}
      {scanOpen ? (
        <View
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#000000cc',
            justifyContent: 'flex-end',
          }}
        >
          <View
            style={{
              backgroundColor: theme.surface,
              borderTopWidth: 1,
              borderTopColor: theme.border,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: 20,
              gap: 14,
              maxHeight: '70%',
            }}
          >
            <View
              style={{
                width: 48,
                height: 5,
                borderRadius: 3,
                backgroundColor: theme.border,
                alignSelf: 'center',
              }}
            />
            <Row>
              <Row style={{ gap: 8, justifyContent: 'flex-start' }}>
                <Ionicons name="wifi" size={18} color={theme.primaryMuted} />
                <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 }}>
                  {t('ipBindings.connectedDevices')}
                </Text>
              </Row>
              <Press onPress={() => setScanOpen(false)} hitSlop={8}>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>{t('common.close')}</Text>
              </Press>
            </Row>

            {sessionsQuery.isLoading ? (
              <Subtitle>{t('ipBindings.analyzingSessions')}</Subtitle>
            ) : !sessionsQuery.data?.length ? (
              <Empty icon="wifi-outline" text={t('ipBindings.noConnectedDevice')} />
            ) : (
              <ScrollView style={{ maxHeight: 320 }}>
                <View style={{ gap: 8 }}>
                  {sessionsQuery.data.map((s) => (
                    <Press key={s.id} onPress={() => pickSession(s)}>
                      <Card>
                        <Row>
                          <View style={{ flex: 1 }}>
                            <Text
                              style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}
                            >
                              {s.user || t('ipBindings.device')}
                            </Text>
                            <Mono style={{ color: theme.textMuted, fontSize: 11 }}>
                              {s.macAddress ?? '—'} · {s.ipAddress ?? '—'}
                            </Mono>
                          </View>
                          <Text
                            style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}
                          >
                            {t('ipBindings.select')}
                          </Text>
                        </Row>
                      </Card>
                    </Press>
                  ))}
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      ) : null}

      <ConfirmDialog
        visible={pendingDelete != null}
        icon="trash-outline"
        title={t('ipBindings.deleteConfirmTitle')}
        message={t('ipBindings.deleteConfirmMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        busy={removeBusy}
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete.id);
        }}
        onCancel={() => setPendingDelete(null)}
      />

      <BottomNav active="index" />
    </View>
  );
}
