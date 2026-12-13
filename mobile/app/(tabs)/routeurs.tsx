export { ScreenErrorBoundary as ErrorBoundary } from "@/src/components/ScreenErrorBoundary";
import { RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { api, extractErrorMessage, type RouterItem } from "@/src/lib/api";
import { useAuth } from "@/src/providers/auth-provider";
import { useSseLive } from "@/src/providers/live-events-provider";
import { formatNumber } from "@/src/lib/format";
import { orderForAttention } from "@/src/lib/homeNetwork";
import { readyTickets, routerQuota } from "@/src/lib/networkList";
import {
  Banner,
  Card,
  Empty,
  ErrorState,
  icon,
  Press,
  radius,
  Row,
  SkeletonCard,
  space,
  type,
  weight,
} from "@/src/components/ui";
import { useTheme } from "@/src/providers/theme-provider";
import { BottomNav, useBottomNavHeight } from "@/src/components/BottomNav";
import { AppHeader } from "@/src/components/AppHeader";
import { RouterStatusDot } from "@/src/components/RouterStatusDot";
import { useBackToDashboard } from "@/src/hooks/use-back-to-dashboard";
import { useRevenuePrivacy } from "@/src/hooks/useRevenuePrivacy";

type Stats = {
  clients: number | null;
  revenue: number | null;
  ready: number | null;
};

function Stat({ value, label }: { value: string; label: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1 }}>
      <Text
        style={{
          color: theme.text,
          fontSize: type.title,
          fontWeight: weight.bold,
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
      </Text>
      <Text
        numberOfLines={1}
        style={{ color: theme.textMuted, fontSize: type.caption }}
      >
        {label}
      </Text>
    </View>
  );
}

export default function RouteursScreen() {
  useBackToDashboard();
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const navHeight = useBottomNavHeight();
  const { entitlement } = useAuth();
  const sseLive = useSseLive();
  const revenue = useRevenuePrivacy();
  const query = useQuery({
    queryKey: ["routers"],
    queryFn: api.routers.list,
    refetchInterval: sseLive ? false : 30_000,
    placeholderData: keepPreviousData,
  });
  const list = query.data ?? [];
  const ordered = orderForAttention(list, (r) => r.health);

  // Même clé que l'Accueil : un seul appel pour le revenu du jour de tous les routeurs.
  const overview = useQuery({
    queryKey: [
      "analytics",
      "overview",
      "today",
      undefined,
      undefined,
      undefined,
    ],
    queryFn: () => api.analytics.overview({ period: "today" }),
    placeholderData: keepPreviousData,
  });
  const summaries = useQueries({
    queries: list.map((r) => ({
      queryKey: ["metrics", "today", r.id],
      queryFn: () => api.metrics.summary("today", r.id),
    })),
  });
  const batches = useQueries({
    queries: list.map((r) => ({
      queryKey: ["batches", r.id],
      queryFn: () => api.routers.listBatches(r.id),
    })),
  });

  function statsOf(r: RouterItem): Stats {
    const i = list.indexOf(r);
    const perRouter = overview.data?.routersSummary.find(
      (s) => s.routerId === r.id,
    );
    return {
      clients: summaries[i]?.data?.activeSessions ?? null,
      revenue: overview.data ? (perRouter?.revenueXof ?? 0) : null,
      ready: readyTickets(batches[i]?.data),
    };
  }

  function statusLine(r: RouterItem): string {
    if (r.health === "OFFLINE") {
      if (!r.lastHeartbeat) return t("network.offline");
      const time = new Date(r.lastHeartbeat).toLocaleTimeString(i18n.language, {
        hour: "2-digit",
        minute: "2-digit",
      });
      return t("network.offlineSince", { time });
    }
    const mode =
      r.mode === "REMOTE" ? t("network.modeRemote") : t("network.modeLocal");
    return r.health === "ONLINE"
      ? `${t("network.online")} · ${mode}`
      : `${t("network.unknown")} · ${mode}`;
  }

  const num = (n: number | null) =>
    n == null ? "—" : formatNumber(n, i18n.language);
  const quota = routerQuota(list.length, entitlement.routerLimit);

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <AppHeader
        title={t("bottomNav.network")}
        subtitle={
          query.isSuccess
            ? t("network.count", { count: list.length })
            : undefined
        }
      />
      {query.isLoading ? (
        <View style={{ padding: space.lg, gap: space.md }}>
          <SkeletonCard />
          <SkeletonCard />
        </View>
      ) : query.isError && list.length === 0 ? (
        <ErrorState
          message={extractErrorMessage(query.error)}
          onRetry={() => query.refetch()}
          retrying={query.isRefetching}
        />
      ) : (
        <ScrollView
          contentContainerStyle={{
            padding: space.lg,
            gap: space.md,
            paddingBottom: navHeight + space.lg,
          }}
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching}
              onRefresh={() => {
                query.refetch();
                overview.refetch();
                summaries.forEach((q) => q.refetch());
                batches.forEach((q) => q.refetch());
              }}
              tintColor={theme.primary}
            />
          }
        >
          {query.isError ? (
            <Banner tone="danger">{extractErrorMessage(query.error)}</Banner>
          ) : null}
          {list.length === 0 ? (
            <Empty
              text={t("routers.noRouter")}
              icon="git-network-outline"
              action={{
                label: t("routers.addRouter"),
                onPress: () => router.push("/add-router"),
              }}
            />
          ) : (
            ordered.map((r) => {
              const s = statsOf(r);
              const offline = r.health === "OFFLINE";
              return (
                <Press
                  key={r.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${r.alias || r.identity}, ${statusLine(r)}`}
                  accessibilityHint={t("routers.openDashboard")}
                  onPress={() => router.push(`/router/${r.id}`)}
                >
                  <Card
                    style={{
                      gap: space.md,
                      borderWidth: 1,
                      borderColor: offline ? theme.danger : theme.border,
                    }}
                  >
                    <Row style={{ gap: space.md }}>
                      <RouterStatusDot health={r.health} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={{
                            color: theme.text,
                            fontSize: type.bodyLg,
                            fontWeight: weight.bold,
                          }}
                        >
                          {r.alias || r.identity}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={{
                            color: offline ? theme.danger : theme.textMuted,
                            fontSize: type.caption,
                          }}
                        >
                          {statusLine(r)}
                        </Text>
                      </View>
                      <Ionicons
                        name="chevron-forward"
                        size={icon.sm}
                        color={theme.textMuted}
                      />
                    </Row>
                    <View
                      style={{
                        flexDirection: "row",
                        gap: space.md,
                        borderTopWidth: 1,
                        borderTopColor: theme.border,
                        paddingTop: space.md,
                      }}
                    >
                      <Stat
                        value={num(s.clients)}
                        label={t("network.clients", { count: s.clients ?? 0 })}
                      />
                      <Stat
                        value={revenue.hidden ? "•••" : num(s.revenue)}
                        label={t("network.revenueToday")}
                      />
                      <Stat value={num(s.ready)} label={t("network.ready")} />
                    </View>
                  </Card>
                </Press>
              );
            })
          )}

          {list.length > 0 ? (
            <Press
              accessibilityRole="button"
              onPress={() => router.push("/add-router")}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: space.sm,
                  minHeight: 52,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderStyle: "dashed",
                  borderColor: theme.border,
                }}
              >
                <Ionicons name="add" size={icon.md} color={theme.primary} />
                <Text
                  style={{
                    color: theme.primary,
                    fontSize: type.body,
                    fontWeight: weight.semibold,
                  }}
                >
                  {t("routers.addRouter")}
                </Text>
              </View>
            </Press>
          ) : null}
          {quota ? (
            <Text
              style={{
                color: quota.full ? theme.warning : theme.textMuted,
                fontSize: type.caption,
                textAlign: "center",
              }}
            >
              {quota.full
                ? t("network.quotaFull", { limit: quota.limit })
                : t("network.quota", {
                    count: quota.count,
                    limit: quota.limit,
                  })}
            </Text>
          ) : null}
        </ScrollView>
      )}
      <BottomNav active="routeurs" />
    </View>
  );
}
