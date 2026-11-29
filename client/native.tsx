import React, { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, Platform, Pressable, Text, View } from "react-native";
import {
  useAgent,
  type PluginButtonContentProps,
  type PluginButtonIconProps,
  type PluginButtonRegistration,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { taskStateRpc, archiveChildrenRpc } from "../shared/contracts";
import { nativeClientReportRpc } from "../shared/native-report";
import {
  findNativeButton,
  findNativeTrack,
  isNativeRowFinished,
  nativeRowStatus,
  nativeManagedAddress,
  nativeRowKey,
  setNativeDisplay,
  type NativeFiber,
  type NativeRow,
} from "./native-host";
import { NativePanelSession } from "./native-session";

interface Entry {
  session: NativePanelSession;
  registration?: PluginButtonRegistration;
  ready: boolean;
  hidden: boolean;
  stage: string;
  probe: any;
  scan?: () => void;
}
const TITLE = "子 Agent";
function rowTitle(row: NativeRow): string {
  return row.description?.trim() || row.title?.trim() || "子 Agent";
}
function countLabel(rows: NativeRow[]): string {
  const running = rows.filter((r) => nativeRowStatus(r) === "running").length;
  const failed = rows.filter((r) => ["failed", "error"].includes(nativeRowStatus(r))).length;
  return [
    `${rows.length} 个子 agent`,
    running ? `${running} 个运行中` : "",
    failed ? `${failed} 个失败` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function startNativePanel(client: PluginClientContext): () => void {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return () => {};
  const platform = Platform.OS;
  const entries = new Map<string, Entry>();
  let disposed = false,
    active = AppState.currentState !== "background",
    listing = false;
  const report = (stage: string, entry?: Entry) => {
    if (disposed) return;
    void client
      .rpc(nativeClientReportRpc, {
        platform,
        osVersion: String(Platform.Version),
        stage,
        build: "20261117-mobile-archive-deadline-v4",
        rows: entry?.session.rows().length ?? 0,
        originalHidden: entry?.hidden ?? false,
        agentId: entry?.session.scope.agentId,
      })
      .catch(() => {});
  };
  report("loaded");
  function refresh(entry: Entry): void {
    if (active && !disposed && entry.ready)
      void entry.session.refresh().catch(() => report("status-unavailable", entry));
  }
  function register(agentId: string, workspaceId: string): void {
    if (entries.has(agentId) || disposed) return;
    let entry: Entry;
    function Probe(props: PluginButtonIconProps) {
      useSyncExternalStore(
        entry.session.subscribe,
        entry.session.getRevision,
        entry.session.getRevision,
      );
      const ref = useRef<any>(null);
      useLayoutEffect(() => {
        const own = findNativeButton(ref.current, TITLE);
        if (own) setNativeDisplay(own, entry.ready && entry.session.rows().length > 0);
      });
      useEffect(() => {
        if (disposed) return;
        entry.probe = ref.current;
        let original: NativeFiber | undefined,
          restoreOriginal: (() => void) | undefined,
          restoreOwn: (() => void) | undefined;
        const scan = () => {
          if (disposed || !active) return;
          const binding = findNativeTrack(ref.current, entry.session.scope);
          if (!binding) {
            restoreOriginal?.();
            restoreOriginal = undefined;
            original = undefined;
            const changed = entry.ready || entry.stage !== "awaiting-host";
            entry.ready = false;
            entry.hidden = false;
            entry.stage = "awaiting-host";
            const own = findNativeButton(ref.current, TITLE);
            if (own) restoreOwn ??= setNativeDisplay(own, false);
            if (changed) report(entry.stage, entry);
            return;
          }
          const previous = entry.session.rows();
          entry.session.bind(binding.props);
          if (original !== binding.header) {
            restoreOriginal?.();
            restoreOriginal = undefined;
            original = binding.header;
          }
          if (binding.header) {
            const restore = setNativeDisplay(binding.header, false);
            if (restore) {
              restoreOriginal ??= restore;
              entry.hidden = true;
            }
          } else entry.hidden = false;
          // If the expected host header cannot be safely hidden, retain its working UI.
          const ready = binding.props.rows.length === 0 || entry.hidden;
          const changed =
            entry.ready !== ready || entry.stage !== (ready ? "attached" : "unsupported-header");
          entry.ready = ready;
          entry.stage = ready ? "attached" : "unsupported-header";
          const own = findNativeButton(ref.current, TITLE);
          if (own) {
            const restore = setNativeDisplay(own, ready && entry.session.rows().length > 0);
            restoreOwn ??= restore;
          }
          if (changed || entry.session.rows() !== previous) report(entry.stage, entry);
        };
        entry.scan = scan;
        scan();
        refresh(entry);
        const timer = setInterval(scan, 750);
        return () => {
          clearInterval(timer);
          restoreOriginal?.();
          restoreOwn?.();
          entry.scan = undefined;
          entry.probe = null;
          entry.ready = false;
          entry.hidden = false;
        };
      }, []);
      const rows = entry.session.rows(),
        running = rows.some((r) => nativeRowStatus(r) === "running");
      return (
        <View ref={ref} collapsable={false}>
          {running ? (
            <ActivityIndicator size="small" color={props.color} />
          ) : (
            <Icon name="Bot" size={props.size} color={props.color} />
          )}
        </View>
      );
    }
    function ManagedFacts({ id, color }: { id: string; color: string }) {
      const model = useAgent(id, (a) => a.model),
        effort = useAgent(id, (a) => a.thinkingOptionId);
      const text = [model, effort].filter(Boolean).join(" · ");
      return text ? (
        <Text numberOfLines={1} style={{ color, fontSize: 13 }}>
          {text}
        </Text>
      ) : null;
    }
    function Content({ theme, close }: PluginButtonContentProps) {
      useSyncExternalStore(
        entry.session.subscribe,
        entry.session.getRevision,
        entry.session.getRevision,
      );
      useEffect(() => {
        entry.scan?.();
        refresh(entry);
      }, []);
      const rows = entry.session.rows(),
        finished = rows.some(isNativeRowFinished),
        archiving = entry.session.isArchiving();
      return (
        <View style={{ gap: 4 }}>
          {!!entry.session.error && <Text accessibilityRole="alert" style={{color:theme.colors.foreground}}>{entry.session.error}</Text>}
          {finished && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={archiving ? "正在归档子 agent" : "归档已完成的子 agent"}
              accessibilityState={{ disabled: archiving, busy: archiving }}
              disabled={archiving}
              onPress={() => entry.session.archiveFinished(rows)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                padding: 10,
                borderRadius: 8,
                backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
              })}
            >
              <Icon name="Archive" size={18} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>
                {archiving ? `正在归档（${entry.session.pendingArchiveCount()} 个待确认）` : "归档已完成的子 agent"}
              </Text>
            </Pressable>
          )}
          {rows.map((row) => {
            const status = nativeRowStatus(row),
              title = rowTitle(row),
              pending = entry.session.isArchivePending(row),
              canArchive = !archiving && (row.kind === "paseo" ? !!nativeManagedAddress(row) : isNativeRowFinished(row));
            return (
              <View
                key={nativeRowKey(row)}
                testID={"native-subagent-row-" + row.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  minWidth: 0,
                  minHeight: 48,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  borderRadius: 8,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={title}
                  onPress={() => {
                    close();
                    entry.session.open(row);
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  {status === "running" ? (
                    <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                  ) : (
                    <Icon
                      name={["failed", "error"].includes(status) ? "CircleAlert" : "Bot"}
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
                      {title}
                    </Text>
                    {row.kind === "paseo" ? (
                      <ManagedFacts id={row.id} color={theme.colors.foregroundMuted} />
                    ) : (
                      <Text
                        numberOfLines={1}
                        style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}
                      >
                        {row.subtitle || row.title || "Sub-agent"}
                      </Text>
                    )}
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={(pending ? "正在归档 " : "归档 ") + title}
                  accessibilityState={{ disabled: !canArchive, busy: pending }}
                  disabled={!canArchive}
                  onPress={() => entry.session.archive(row)}
                  hitSlop={6}
                  style={({ pressed }) => ({
                    flexShrink: 0,
                    width: 32,
                    height: 32,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 4,
                    opacity: canArchive ? 1 : 0.4,
                    backgroundColor: pressed ? theme.colors.surface2 : "transparent",
                  })}
                >
                  {pending ? <ActivityIndicator size="small" color={theme.colors.foregroundMuted} /> : <Icon name="Archive" size={18} color={theme.colors.foregroundMuted} />}
                </Pressable>
              </View>
            );
          })}
          {!rows.length && (
            <Text style={{ color: theme.colors.foregroundMuted, padding: 12 }}>暂无子 agent</Text>
          )}
        </View>
      );
    }
    const session = new NativePanelSession({ serverId: "", agentId }, (input) =>
      client.rpc(taskStateRpc, input),
      input=>client.rpc(archiveChildrenRpc,input),
    );
    // The bound client belongs to one daemon. Use the SDK host identity supplied when the pill mounts.
    function ScopedProbe(props: PluginButtonIconProps) {
      if (!session.scope.serverId) session.scope.serverId = props.host.id;
      return <Probe {...props} />;
    }
    entry = { session, ready: false, hidden: false, stage: "registered", probe: null };
    entries.set(agentId, entry);
    const registration = client.addComposerPill({
      id: "native-subagents",
      workspaceId,
      agentId,
      button: {
        title: TITLE,
        label: "子 Agent",
        icon: ScopedProbe,
        behavior: { kind: "popover", Content },
      },
    });
    entry.registration = registration;
    session.subscribe(() => {
      registration.update({ label: countLabel(session.rows()) });
      entry.scan?.();
    });
  }
  async function list() {
    if (disposed || !active || listing) return;
    listing = true;
    try {
      const response = await client.paseo.agents.list({ page: { limit: 100 } });
      if (disposed) return;
      if (!response || !Array.isArray(response.entries) || !response.entries.every(item =>
        item?.agent && typeof item.agent.id === "string"
        && (item.agent.workspaceId == null || typeof item.agent.workspaceId === "string")))
        throw new Error("INVALID_DIRECTORY");
      for (const { agent } of response.entries)
        if (agent.workspaceId && !agent.archivedAt) register(agent.id, agent.workspaceId);
    } catch {
      report("agent-directory-unavailable");
    } finally {
      listing = false;
    }
  }
  void list();
  const listingTimer = setInterval(() => void list(), 15000);
  const statusTimer = setInterval(() => {
    if (active && !disposed) for (const entry of entries.values()) if (entry.probe) refresh(entry);
  }, 5000);
  const heartbeat = setInterval(() => {
    if (active && !disposed)
      for (const entry of entries.values()) if (entry.probe) report(entry.stage, entry);
  }, 30000);
  const appState = AppState.addEventListener("change", (state) => {
    active = state === "active";
    if (active) {
      void list();
      for (const entry of entries.values()) {
        entry.scan?.();
        refresh(entry);
      }
    }
  });
  return () => {
    disposed = true;
    clearInterval(listingTimer);
    clearInterval(statusTimer);
    clearInterval(heartbeat);
    appState.remove();
    for (const entry of entries.values()) {
      entry.registration?.remove();
      entry.session.dispose();
    }
    entries.clear();
  };
}
