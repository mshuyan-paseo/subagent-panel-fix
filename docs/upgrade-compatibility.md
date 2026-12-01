# Upgrade compatibility

`subagent-panel-fix` targets Paseo `>=0.15.0` (currently verified against `@getpaseo/plugin` `0.17.3`).

## Compatibility boundaries

1. **Public Paseo plugin contracts**:
   - `subagent-panel-fix` no longer registers an `agent.create` hook and does not inject or modify any session system prompt. Delegation policy belongs to the host and each session's own configuration.
   - `subagent-panel.task-state`, `subagent-panel.archive`, `subagent-panel.history-state`, and `subagent-panel.native-report` RPC contracts use Zod validation and deduplicate unchanged mobile heartbeat reports.
   - Missing local OpenCode SQLite storage falls back to `[]` instead of throwing.
   - Codex child evidence prefers the latest `state_N.sqlite` `threads.rollout_path` (covering `sessions/` and `archived_sessions/`, including `.jsonl.zst` archives) and only falls back to scanning both directories when SQLite is unavailable. Guards: strict codexHome containment, 32MB per-file limit (also on decompressed output), `size:mtimeMs:ctimeMs` signature cache with 2048-entry LRU, 2000 ids per call, last-event-wins, and archived-without-terminal normalization to `canceled`.
   - Historical timeline cards use the public `addTimelineTransformer`/`addTimelineRenderer` APIs behind `typeof` feature detection; clients older than the API keep the untouched native cards, so `requirements.paseo` stays `>=0.15.0`. The transformer payload is purely static (`callId`, `subAgentType`, `description`, `originalStatus`) and the renderer overrides status only with server-verified native terminal evidence.
2. **Private UI / store probing surfaces (most likely to change across Paseo upgrades)**:
   - Web desktop store discovery (`client/web-discovery.ts`) looks up `useProviderSubagentStore` / `useSessionStore` and falls back to DOM/React fiber inspection (`client/web.ts`) if store module discovery is unavailable.
   - Native mobile adaptation (`client/native.tsx` / `client/native-host.ts`) walks React fibers on `SubagentsTrack`.
   - Web DOM/store operations in `client/web.ts` are guarded with `try/catch` and one-time warning throttling so future UI changes degrade cleanly instead of breaking the host app.

## Upgrade check

Run these steps after any Paseo upgrade:

1. Update `@getpaseo/plugin` in `package.json` to match the installed Paseo desktop/CLI version.
2. Run `npm install`.
3. Run `npm run typecheck`.
4. Run `npm test`.
5. Run `paseo plugin reload subagent-panel-fix`.
6. Confirm `paseo plugin ls` reports `subagent-panel-fix` as `running` with no errors.
7. Open a Codex session with subagents on desktop (and mobile if applicable) and verify long titles, status syncing, and archive icons work as expected.
