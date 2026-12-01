import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { installPanelFix } from "./client/web";
import { Platform } from "react-native";
import { startNativePanel } from "./client/native";
import { installHistoryTimeline } from "./client/history-timeline";
import {useRpc} from '@getpaseo/plugin/client';
import {nativeClientReportRpc} from './shared/native-report';
import { archiveChildrenRpc, taskStateRpc } from "./shared/contracts";
function PanelActivation({ theme, layout, client }: PluginSidebarItemProps & { client: PluginClientContext }) {
  const report=useRpc(nativeClientReportRpc);
  useEffect(() => {
    if (layout.platform !== "web") return;
    return installPanelFix({
      muted: theme.colors.foregroundMuted,
      foreground: theme.colors.foreground,
      hover: theme.colors.surface2,
      compact: layout.compact,
    },stage=>{void report({platform:'web',osVersion:'desktop',stage,build:'20261105-desktop-store-discovery-v1',rows:0,originalHidden:false}).catch(()=>{});},{
      state: input => client.rpc(taskStateRpc, input),
      archive: input => client.rpc(archiveChildrenRpc, input),
    });
  }, [
    theme.colors.foregroundMuted,
    theme.colors.foreground,
    theme.colors.surface2,
    layout.compact,
    layout.platform,
    client,
  ]);
  return null;
}
export default function contribute(client: PluginClientContext) {
  const removeHistoryTimeline = installHistoryTimeline(client);
  if (Platform.OS === "ios" || Platform.OS === "android") {
    const stopNativePanel = startNativePanel(client);
    return () => {
      stopNativePanel();
      removeHistoryTimeline();
    };
  }
  const Component = (props: PluginSidebarItemProps) => PanelActivation({ ...props, client });
  const removeSidebarItem = client.addSidebarHeaderItem({
    id: "subagent-panel-activation",
    title: "子 Agent 面板",
    Component,
  });
  return () => {
    removeSidebarItem();
    removeHistoryTimeline();
  };
}
