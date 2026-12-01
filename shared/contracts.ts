import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
export const taskStateRpc = defineRpc({
  name: "subagent-panel.task-state",
  input: z
    .object({
      provider: z.enum(["codex", "opencode"]),
      ids: z.array(z.string().min(1).max(128)).max(200),
    })
    .strict(),
  output: z
    .object({
      serverId: z.string(),
      provider: z.enum(["codex", "opencode"]),
      archivedIds: z.array(z.string()).optional(),
      states: z.array(
        z.object({
          id: z.string(),
          status: z.enum(["running", "completed", "canceled", "failed"]),
          timestamp: z.string(),
        }),
      ),
    })
    .strict(),
});
export const historyStateRpc = defineRpc({
  name: "subagent-panel.history-state",
  input: z
    .object({
      agentId: z.string().min(1).max(128),
      callIds: z.array(z.string().min(1).max(128)).max(200).optional(),
      hints: z
        .record(
          z.string().min(1).max(128),
          z.array(z.string().min(1).max(128)).max(50),
        )
        .refine((hints) => Object.keys(hints).length <= 200)
        .optional(),
    })
    .strict(),
  output: z
    .object({
      serverId: z.string(),
      supported: z.boolean().optional(),
      states: z.array(
        z
          .object({
            callId: z.string(),
            status: z.enum(["completed", "canceled", "failed"]),
            receiverThreadIds: z.array(z.string()),
          })
          .strict(),
      ),
    })
    .strict(),
});
export const archiveChildrenRpc = defineRpc({
 name:'subagent-panel.archive',
 input:z.object({parentAgentId:z.string().min(1).max(128),provider:z.enum(['codex','opencode']),ids:z.array(z.string().min(1).max(128)).min(1).max(5)}).strict(),
 output:z.object({serverId:z.string(),archivedIds:z.array(z.string()),errors:z.array(z.object({id:z.string(),message:z.string()}))}).strict(),
});
