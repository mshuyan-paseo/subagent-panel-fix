import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { taskStateRpc, archiveChildrenRpc, historyStateRpc } from "./shared/contracts";
import { archiveChildren, archiveNative, nativeDatabase, readNativeMetadata } from './server/native-archive';
import { readCodexParentLineage } from './server/native-lineage';
import { codexHomeDir } from './server/codex-sqlite';
import { createHistoryStateReader } from './server/history-state';
import { createSessionReader } from "./server/session";
import { createOpenCodeSessionReader } from "./server/opencode";
import { nativeProviderFamily } from "./server/native-policy";
import { nativeClientReportRpc, nativeClientStatusRpc } from "./shared/native-report";
import type { z } from "zod";

function resolvePaseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), ".paseo");
}

let cachedServerId: string | null = null;

async function readServerId(): Promise<string> {
  if (cachedServerId) return cachedServerId;
  const id = (await readFile(join(resolvePaseoHome(), "server-id"), "utf8")).trim();
  if (!id) throw new Error("Empty Paseo server-id");
  cachedServerId = id;
  return id;
}

async function readProviderConfigs(): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(join(resolvePaseoHome(), "config.json"), "utf8");
    const parsed = JSON.parse(raw) as { agents?: { providers?: Record<string, unknown> } };
    return parsed.agents?.providers ?? {};
  } catch (error) {
    console.warn("[subagent-panel-fix] Unable to read Paseo provider configs:", error instanceof Error ? error.message : String(error));
    return {};
  }
}

export default function contribute(server: PluginServerContext) {
  const nativeReports: z.infer<typeof nativeClientStatusRpc.output>["reports"] = [];
  server.handle(nativeClientReportRpc, (request) => {
    const receivedAt = new Date().toISOString();
    const existingIndex = nativeReports.findLastIndex(
      (entry) => entry.platform === request.platform && entry.agentId === request.agentId,
    );
    const existing = existingIndex >= 0 ? nativeReports[existingIndex] : undefined;
    if (
      existing &&
      existing.osVersion === request.osVersion &&
      existing.stage === request.stage &&
      existing.build === request.build &&
      existing.rows === request.rows &&
      existing.originalHidden === request.originalHidden
    ) {
      nativeReports[existingIndex] = { ...existing, receivedAt };
      return {};
    }
    const report = { ...request, receivedAt };
    nativeReports.push(report);
    if (nativeReports.length > 40) nativeReports.shift();
    console.info("native-subagent-client", JSON.stringify(report));
    return {};
  });
  server.handle(nativeClientStatusRpc, async () => ({
    serverId: await readServerId(),
    reports: nativeReports,
  }));
  const codexHome = codexHomeDir();
  const read = createSessionReader(codexHome);
  const readHistory = createHistoryStateReader(codexHome);
  const readOpenCode = createOpenCodeSessionReader(
    join(
      process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
      "opencode",
      "opencode.db",
    ),
  );
  const readStates = (provider: "codex" | "opencode", ids: string[]) =>
    provider === "codex" ? read(ids) : readOpenCode(ids).catch(() => []);
  server.handle(taskStateRpc, async ({ provider, ids }) => ({
    serverId: await readServerId(),
    provider,
    archivedIds: await readNativeMetadata(provider, ids).then(rows => rows.filter(r => r.archived).map(r => r.id)).catch(() => undefined),
    states: await readStates(provider, ids),
  }));
  server.handle(historyStateRpc, async (input, { paseo }) => {
    const serverId = await readServerId();
    const parent = (await paseo.agents.ref(input.agentId).refresh())?.agent;
    const parentNativeId = parent?.persistence?.nativeHandle ?? parent?.persistence?.sessionId;
    if (!parent || !parentNativeId) return { serverId, supported: false, states: [] };
    const providers = await readProviderConfigs();
    // Historical native evidence exists only for the Codex provider family.
    if (nativeProviderFamily(parent.provider, providers as Parameters<typeof nativeProviderFamily>[1]) !== "codex")
      return { serverId, supported: false, states: [] };
    try {
      const states = await readHistory({
        parentNativeId,
        callIds: input.callIds,
        hints: input.hints,
      });
      return { serverId, supported: true, states };
    } catch (error) {
      console.warn(
        "[subagent-panel-fix] History state unavailable:",
        error instanceof Error ? error.message : String(error),
      );
      return { serverId, supported: true, states: [] };
    }
  });
  server.handle(archiveChildrenRpc, async (input, { paseo }) => {
    const parent = (await paseo.agents.ref(input.parentAgentId).refresh())?.agent;
    const parentNativeId = parent?.persistence?.nativeHandle ?? parent?.persistence?.sessionId;
    if (!parent || !parentNativeId) throw Error('Parent native session unavailable');
    const providers = await readProviderConfigs();
    if (nativeProviderFamily(parent.provider, providers as Parameters<typeof nativeProviderFamily>[1]) !== input.provider) {
      throw Error('Parent provider mismatch');
    }
    const result = await archiveChildren(
      { ...input, parentNativeId },
      {
        metadata: ids => readNativeMetadata(input.provider, ids),
        states: ids => readStates(input.provider, ids),
        archive: id => archiveNative(input.provider, id),
        parentLineage: async () => readCodexParentLineage(parentNativeId, await nativeDatabase('codex')),
      },
    );
    return { serverId: await readServerId(), ...result };
  });
  return () => {
    cachedServerId = null;
  };
}
