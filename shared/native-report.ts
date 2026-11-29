import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const report = z.object({
  platform: z.enum(["ios", "android", "web"]),
  osVersion: z.string(),
  stage: z.string().max(80),
  build: z.string().max(80).optional(),
  rows: z.number().int().nonnegative(),
  originalHidden: z.boolean(),
  agentId: z.string().optional(),
});
export const nativeClientReportRpc = defineRpc({
  name: "subagent-panel.native-report",
  input: report,
  output: z.object({}),
});
export const nativeClientStatusRpc = defineRpc({
  name: "subagent-panel.native-status",
  input: z.object({}).strict(),
  output: z.object({
    serverId: z.string(),
    reports: z.array(report.extend({ receivedAt: z.string() })),
  }),
});
