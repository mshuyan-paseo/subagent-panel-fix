/**
 * Historical sub-agent timeline cards, built only on the public plugin API.
 *
 * The transformer replaces Codex `sub_agent` tool calls with a purely static
 * plugin payload (render-time only, never persisted). The renderer shares one
 * query per (host.id, agentId) and overrides the displayed status only when
 * the daemon returns verified native terminal evidence; streaming items and
 * missing evidence always keep the original status.
 */
import {
  useRpc,
  type PluginClientContext,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { z } from "zod";
import { historyStateRpc } from "../shared/contracts";
import { collectHistoryHints, type HistoryHintStore } from "./history-hints";
import { discoverWebStores } from "./web-discovery";

export const HISTORY_CARD_KIND = "subagent-history-card";
export const HISTORY_CARD_VERSION = 1;

type ToolCallTransform = PluginTimelineTransformerContribution<"tool_call">["transform"];
type ToolCallTransformInput = Parameters<ToolCallTransform>[0];
type ToolCallTransformResult = NonNullable<ReturnType<ToolCallTransform>>;

/** Loose, versioned payload contract: unknown keys and missing optionals never fail rendering. */
export const historyCardSchema = z.looseObject({
  callId: z.string().min(1),
  subAgentType: z.string().nullish(),
  description: z.string().nullish(),
  originalStatus: z.string().nullish(),
});
export interface HistoryCardData {
  callId: string;
  subAgentType?: string | null;
  description?: string | null;
  originalStatus?: string | null;
  [key: string]: unknown;
}

const TERMINAL_STATUSES = ["completed", "canceled", "failed"];

/** Verified native terminal evidence wins; otherwise the original status is preserved. */
export function resolveCardStatus(
  originalStatus: string | null | undefined,
  verified: string | null | undefined,
): string {
  if (verified && TERMINAL_STATUSES.includes(verified)) return verified;
  return originalStatus ?? "running";
}

/**
 * Pure, synchronous and deterministic: the payload carries only static facts,
 * so reference-based memoization can never observe a stale or mutated result.
 * Only running `sub_agent` items with a usable callId are claimed; terminal
 * items keep the untouched native Paseo card.
 */
export function transformSubAgentItem({
  item,
}: ToolCallTransformInput): ToolCallTransformResult | undefined {
  const detail = item.detail;
  if (!detail || detail.type !== "sub_agent") return undefined;
  if (typeof item.callId !== "string" || item.callId.length === 0) return undefined;
  if (item.status !== "running") return undefined;
  return {
    items: [
      {
        type: "plugin",
        kind: HISTORY_CARD_KIND,
        version: HISTORY_CARD_VERSION,
        data: {
          callId: item.callId,
          subAgentType: typeof detail.subAgentType === "string" ? detail.subAgentType : null,
          description: typeof detail.description === "string" ? detail.description : null,
          originalStatus: item.status,
        },
      },
    ],
  };
}

const STATUS_LABELS: Record<string, string> = {
  running: "运行中",
  completed: "已完成",
  canceled: "已取消",
  failed: "失败",
};

export interface HistoryQueryData {
  supported?: boolean;
  serverId: string;
  states: Array<{ callId: string; status: string }>;
}

/**
 * Polling stops as soon as the host reports a non-Codex session or this call
 * has verified terminal evidence; otherwise the shared query refreshes at 5s.
 */
export function resolveHistoryRefetchInterval(
  data: HistoryQueryData | undefined,
  hostId: string,
  callId: string,
): number | false {
  if (data?.supported === false) return false;
  if (data && data.serverId === hostId) {
    const status = data.states.find((state) => state.callId === callId)?.status;
    if (status && TERMINAL_STATUSES.includes(status)) return false;
  }
  return 5000;
}

/** Native-style Sub-agent badge card; pure React Native on desktop and mobile. */
export function SubAgentHistoryCard({
  item,
  agentId,
  theme,
  host,
  layout,
}: PluginTimelineItemProps<HistoryCardData>) {
  const request = useRpc(historyStateRpc);
  const { data } = useQuery({
    queryKey: ["subagent-panel-fix", "history-state", host.id, agentId],
    queryFn: async () => {
      let hints: Record<string, string[]> | undefined;
      if (Platform.OS === "web") {
        try {
          const stores = await discoverWebStores();
          hints = collectHistoryHints(stores.store as HistoryHintStore, host.id, agentId);
        } catch {
          /* Store discovery unavailable: server rollout evidence alone is sufficient. */
        }
      }
      return request({ agentId, hints });
    },
    refetchInterval: (query) =>
      resolveHistoryRefetchInterval(query.state.data, host.id, item.data.callId),
    staleTime: 4000,
  });
  const verified =
    data && data.serverId === host.id
      ? data.states.find((state) => state.callId === item.data.callId)?.status
      : undefined;
  const status = resolveCardStatus(item.data.originalStatus, verified);
  const running = status === "running";
  const badgeColor =
    status === "completed"
      ? theme.colors.statusSuccess
      : status === "failed"
        ? theme.colors.statusDanger
        : status === "canceled"
          ? theme.colors.statusWarning
          : theme.colors.foregroundMuted;
  return (
    <View
      testID={"subagent-history-card-" + item.data.callId}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minWidth: 0,
        paddingHorizontal: layout.compact ? 8 : 10,
        paddingVertical: layout.compact ? 6 : 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {running ? (
        <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
      ) : (
        <Icon
          name={status === "failed" ? "CircleAlert" : "Bot"}
          size={16}
          color={theme.colors.foregroundMuted}
        />
      )}
      <View style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ color: theme.colors.foreground, fontSize: 14 }}
        >
          {item.data.subAgentType || "Sub-agent"}
        </Text>
        {item.data.description ? (
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}
          >
            {item.data.description}
          </Text>
        ) : null}
      </View>
      <View
        style={{
          flexShrink: 0,
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.colors.surface2,
        }}
      >
        <Text style={{ color: badgeColor, fontSize: 12 }}>
          {STATUS_LABELS[status] ?? status}
        </Text>
      </View>
    </View>
  );
}

/**
 * Feature-detected registration: older Paseo clients without the public
 * timeline API keep the untouched native cards (requirements stay >=0.15.0).
 */
export function installHistoryTimeline(client: PluginClientContext): () => void {
  if (
    typeof client.addTimelineTransformer !== "function" ||
    typeof client.addTimelineRenderer !== "function"
  )
    return () => {};
  const removeTransformer = client.addTimelineTransformer({
    id: HISTORY_CARD_KIND,
    query: { itemType: "tool_call" },
    transform: transformSubAgentItem,
  });
  const removeRenderer = client.addTimelineRenderer({
    kind: HISTORY_CARD_KIND,
    version: HISTORY_CARD_VERSION,
    schema: historyCardSchema,
    Component: SubAgentHistoryCard,
  });
  return () => {
    removeTransformer();
    removeRenderer();
  };
}
