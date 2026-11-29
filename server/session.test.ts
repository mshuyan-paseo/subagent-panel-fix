import { expect, test } from "vitest";
import { readTaskState } from "./session";
const event = (type: string, timestamp = "2026-10-26T01:00:00Z") =>
  JSON.stringify({ type: "event_msg", timestamp, payload: { type } });
test("completion settles the task; a later start reopens it", () => {
  expect(readTaskState([event("task_started"), event("task_complete")])).toMatchObject({
    status: "completed",
  });
  expect(readTaskState([event("task_complete"), event("task_started")])).toMatchObject({
    status: "running",
  });
});
test("aborted task is canceled, never inferred from assistant text or age", () => {
  expect(readTaskState([event("task_started"), event("turn_aborted")])).toMatchObject({
    status: "canceled",
  });
  expect(
    readTaskState([
      JSON.stringify({ type: "response_item", payload: { role: "assistant", content: "done" } }),
    ]),
  ).toBeNull();
  expect(readTaskState(["{truncated", event("task_started")])).toMatchObject({ status: "running" });
});
