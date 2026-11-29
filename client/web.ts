/// <reference lib="dom" />
import { reconcile, type Descriptor, type Correction } from "./reconcile";
import { groupNativeStatusRequests, type NativeProvider } from "./native-adapters";
import { discoverWebStores } from "./web-discovery";
interface WebFiber {
  return?: WebFiber;
  memoizedProps?: Record<string, any>;
}
export interface WebTrackBinding {
  agentId: string;
  props: {
    serverId: string;
    rows: Array<{
      kind: string;
      id: string;
      provider: string;
      status: string;
      parentAgentId?: string;
    }>;
    onOpenSubagent: Function;
    onOpenProviderSubagent: Function;
    onArchiveSubagent: Function;
  };
}
export interface PanelRpc {
  state(input: { provider: NativeProvider; ids: string[] }): Promise<Reply>;
  archive(input: {
    parentAgentId: string;
    provider: NativeProvider;
    ids: string[];
  }): Promise<{ serverId: string; archivedIds: string[]; errors: Array<{ id: string; message: string }> }>;
}
export function findWebTrack(fiber: WebFiber | undefined): WebTrackBinding | undefined {
  let candidate: WebTrackBinding["props"] | undefined;
  let agentId: string | undefined;
  for (let node = fiber, depth = 0; node && depth++ < 200; node = node.return) {
    const props = node.memoizedProps;
    if (!agentId && typeof props?.agentId === "string") agentId = props.agentId;
    if (
      !candidate &&
      Array.isArray(props?.rows) &&
      typeof props.serverId === "string" &&
      typeof props.onOpenSubagent === "function" &&
      typeof props.onOpenProviderSubagent === "function" &&
      typeof props.onArchiveSubagent === "function"
    ) {
      candidate = props as WebTrackBinding["props"];
    }
  }
  return candidate && agentId ? { agentId, props: candidate } : undefined;
}
export function shouldHideArchivedHeader(
  rows: ReadonlyArray<{ kind: string; id: string }>,
  archivedIds: ReadonlySet<string>,
): boolean {
  return rows.length > 0 && rows.every(row => row.kind === "provider" && archivedIds.has(row.id));
}
function domFiber(element: any): WebFiber | undefined {
  const key = Object.keys(element ?? {}).find(
    value => value.startsWith("__reactFiber$") || value.startsWith("__reactInternalInstance$"),
  );
  return key ? element[key] : undefined;
}
export interface PanelAppearance {
  muted: string;
  foreground: string;
  hover: string;
  compact: boolean;
}
export function panelCss(appearance: PanelAppearance): string {
  const size = appearance.compact ? 32 : 20;
  const glyph = appearance.compact ? 18 : 14;
  return `
[data-testid^="subagents-track-row-"][role="button"] { min-width:0!important; max-width:100%!important; }
[data-testid^="subagents-track-row-"][role="button"] > div { min-width:0!important; max-width:100%!important; }
[data-testid^="subagents-track-row-"][role="button"] > div > div:nth-child(2) { flex:1 1 auto!important; min-width:0!important; overflow:hidden!important; }
[data-testid^="subagents-track-detach-"] { display:none!important; }
[data-subagent-panel-archived="true"] { display:none!important; }
[data-subagent-panel-archived-header="true"] { display:none!important; }
[data-testid^="subagents-track-row-"][role="button"] > div > div:last-child:has([data-testid^="subagents-track-archive-"]),
.subagent-panel-actions { display:flex!important; flex-direction:row!important; align-items:center!important; gap:4px!important; flex:0 0 auto!important; opacity:1!important; pointer-events:auto!important; }
:is([data-testid^="subagents-track-row-"][role="button"] [data-testid^="subagents-track-archive-"], .subagent-panel-action) {
  display:inline-flex!important; flex:0 0 ${size}px!important; width:${size}px!important; height:${size}px!important; min-width:${size}px!important;
  align-items:center!important; justify-content:center!important; padding:0!important; border:0!important; border-radius:4px!important;
  appearance:none!important; background:transparent!important; color:${appearance.muted}!important; opacity:1!important; cursor:pointer;
}
:is([data-testid^="subagents-track-row-"][role="button"] [data-testid^="subagents-track-archive-"], .subagent-panel-action) svg {
  width:${glyph}px!important; height:${glyph}px!important; stroke:${appearance.muted}!important; stroke-width:2!important; fill:none!important;
}
:is([data-testid^="subagents-track-row-"][role="button"] [data-testid^="subagents-track-archive-"], .subagent-panel-action):hover { background:${appearance.hover}!important; }
:is([data-testid^="subagents-track-row-"][role="button"] [data-testid^="subagents-track-archive-"], .subagent-panel-action):focus-visible { outline:1px solid ${appearance.foreground}!important; outline-offset:1px; }
:is([data-testid^="subagents-track-row-"][role="button"] [data-testid^="subagents-track-archive-"], .subagent-panel-action):is(:disabled,[aria-disabled="true"]) { opacity:.4!important; cursor:default; background:transparent!important; }
`.replaceAll('[role="button"]',':is([role="button"],[role="menuitem"])');
}
const ARCHIVE_ICON =
  '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v12a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8M10 12h4"/>';
const warnedStages = new Set<string>();
function warnOnce(stage: string, message: string, error?: unknown): void {
  if (warnedStages.has(stage)) return;
  warnedStages.add(stage);
  console.warn(`[subagent-panel-fix] ${message}`, error instanceof Error ? error.message : (error ?? ""));
}
interface Store {
  getState(): {
    hiddenFromTrack?:Set<string>;
    descriptors: Map<string, Descriptor>;
    timelines: Map<string, unknown>;
    applyUpdate: (serverId: string, payload: unknown) => void;
    hideFromTrack: (serverId: string, parentAgentId: string, ids: string[]) => void;
  };
  setState(state: unknown): void;
  subscribe(cb: () => void): () => void;
}
export function setConfirmedArchiveVisibility(store:Pick<Store,'getState'|'setState'>,host:string,parent:string,id:string,archived:boolean):boolean {
  const hidden=store.getState().hiddenFromTrack;
  if(!(hidden instanceof Set))return false;
  const key=host+'\0'+parent+'\0'+id;
  if(hidden.has(key)===archived)return true;
  const next=new Set(hidden);if(archived)next.add(key);else next.delete(key);
  store.setState({hiddenFromTrack:next});return true;
}
interface SessionStore {
  getState(): {
    sessions: Record<
      string,
      {
        client?: {
          invokePluginRpc: (plugin: string, name: string, input: unknown) => Promise<unknown>;
        };
      }
    >;
  };
}
interface Reply {
  serverId: string;
  provider: NativeProvider;
  archivedIds?:string[];
  states: Array<{ id: string; status: string; timestamp: string }>;
}
function nearestDomFiber(element: any): WebFiber | undefined {
  for (let node = element; node; node = node.parentElement) {
    const fiber = domFiber(node);
    if (fiber) return fiber;
  }
}

function installDomFallback(rpc: PanelRpc | undefined, diagnostic: (stage: string) => void): () => void {
  if (!rpc) return () => {};
  const liveRpc = rpc;
  diagnostic("web-dom-track-fallback");
  let disposed = false;
  let busy = false;
  let queued = false;
  let lastHiddenState = "";
  const finalized = new Set<string>();

  async function scan(): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    try {
      const rowElements = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="subagents-track-row-"]'),
      );
      const groups = new Map<
        string,
        {
          binding: WebTrackBinding;
          provider: NativeProvider;
          ids: string[];
        }
      >();
      for (const rowElement of rowElements) {
        const binding = findWebTrack(nearestDomFiber(rowElement));
        if (!binding) continue;
        for (const provider of ["codex", "opencode"] as const) {
          const ids = binding.props.rows
            .filter(row => row.kind === "provider" && row.provider === provider)
            .map(row => row.id)
            .sort();
          if (!ids.length) continue;
          const key = [binding.props.serverId, binding.agentId, provider, ...ids].join("\0");
          groups.set(key, { binding, provider, ids });
        }
      }
      for (const { binding, provider, ids } of groups.values()) {
        let reply: Reply;
        try {
          reply = await liveRpc.state({ provider, ids });
        } catch {
          continue;
        }
        if (
          disposed ||
          reply.serverId !== binding.props.serverId ||
          reply.provider !== provider
        ) {
          continue;
        }
        const archived = new Set(reply.archivedIds ?? []);
        for (const rowElement of rowElements) {
          const id = rowElement.dataset.testid?.slice("subagents-track-row-".length);
          if (id && archived.has(id)) {
            rowElement.dataset.subagentPanelArchived = "true";
            finalized.add(id);
          }
        }
      }
      const headerElements = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="subagents-track-header"]'),
      );
      for (const header of headerElements) {
        const binding = findWebTrack(nearestDomFiber(header));
        if (!binding) continue;
        const archived = new Set<string>();
        for (const provider of ["codex", "opencode"] as const) {
          const ids = binding.props.rows
            .filter(row => row.kind === "provider" && row.provider === provider)
            .map(row => row.id);
          if (!ids.length) continue;
          try {
            const reply = await liveRpc.state({ provider, ids });
            if (reply.serverId === binding.props.serverId && reply.provider === provider) {
              for (const id of reply.archivedIds ?? []) archived.add(id);
            }
          } catch {}
        }
        if (shouldHideArchivedHeader(binding.props.rows, archived)) {
          header.dataset.subagentPanelArchivedHeader = "true";
        } else {
          delete header.dataset.subagentPanelArchivedHeader;
        }
      }
      const hiddenCount = document.querySelectorAll(
        '[data-subagent-panel-archived="true"]',
      ).length;
      const hiddenHeaderCount = document.querySelectorAll(
        '[data-subagent-panel-archived-header="true"]',
      ).length;
      const hiddenState = `${hiddenCount}:${hiddenHeaderCount}`;
      if (hiddenState !== lastHiddenState) {
        lastHiddenState = hiddenState;
        diagnostic(`web-dom-hidden-${hiddenCount}-headers-${hiddenHeaderCount}`);
      }
    } catch (error) {
      warnOnce("domFallbackScan", "DOM fallback scan degraded:", error);
    } finally {
      busy = false;
    }
  }

  function schedule(): void {
    if (disposed || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      void scan();
    });
  }

  async function archiveFinished(event: Event): Promise<void> {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-testid="subagents-track-archive-finished"]')
      : null;
    if (!target) return;
    const binding = findWebTrack(nearestDomFiber(target));
    if (!binding) return;
    const providerRows = binding.props.rows.filter(
      row =>
        row.kind === "provider" &&
        ["completed", "failed", "canceled"].includes(row.status),
    );
    const managedRows = binding.props.rows.filter(
      row => row.kind === "paseo" && ["idle", "error", "closed"].includes(row.status),
    );
    if (!providerRows.length || managedRows.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      for (const provider of ["codex", "opencode"] as const) {
        const rows = providerRows.filter(row => row.provider === provider);
        for (let offset = 0; offset < rows.length; offset += 5) {
          const reply = await liveRpc.archive({
            parentAgentId: binding.agentId,
            provider,
            ids: rows.slice(offset, offset + 5).map(row => row.id),
          });
          if (reply.serverId !== binding.props.serverId) {
            throw new Error("Archive response came from a different host");
          }
          if (reply.errors.length) {
            throw new Error(reply.errors.map(error => error.message).join("; "));
          }
          for (const id of reply.archivedIds) finalized.add(id);
        }
      }
      schedule();
    } catch (error) {
      window.alert("Archive failed: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-testid"],
  });
  const timer = setInterval(() => void scan(), 5_000);
  document.addEventListener("click", archiveFinished, true);
  schedule();
  return () => {
    disposed = true;
    clearInterval(timer);
    observer.disconnect();
    document.removeEventListener("click", archiveFinished, true);
    for (const element of document.querySelectorAll<HTMLElement>(
      '[data-subagent-panel-archived="true"]',
    )) {
      delete element.dataset.subagentPanelArchived;
    }
    for (const element of document.querySelectorAll<HTMLElement>(
      '[data-subagent-panel-archived-header="true"]',
    )) {
      delete element.dataset.subagentPanelArchivedHeader;
    }
  };
}

export function installPanelFix(
  appearance: PanelAppearance,
  diagnostic: (stage: string) => void = () => {},
  rpc?: PanelRpc,
  resolved?: {store:unknown;session:unknown},
): () => void {
  if (typeof document === "undefined") return () => {};
  const style = document.createElement("style");
  style.id = "subagent-panel-fix";
  style.textContent = panelCss(appearance);
  document.head.appendChild(style);
  const runtime = globalThis as unknown as { __r?: (id: number) => Record<string, unknown> };
  diagnostic('web-start-require-'+typeof runtime.__r);
  let store!: Store, session!: SessionStore;
  try {
    if(resolved){store=resolved.store as Store;session=resolved.session as SessionStore;diagnostic('web-attached-named-exports');}
    if (!store?.getState || !session?.getState || !(store.getState().descriptors instanceof Map))
      throw Error("unsupported store");
  } catch {
    const cleanupFallback = installDomFallback(rpc, diagnostic);
    let stopped = false;
    let cleanupDiscovered: (() => void) | undefined;
    if (!resolved) {
      void discoverWebStores().then((stores) => {
        if (stopped) return;
        cleanupFallback();
        style.remove();
        cleanupDiscovered = installPanelFix(appearance, diagnostic, rpc, stores);
      }).catch(() => diagnostic("web-store-discovery-unavailable"));
    }
    return () => {
      stopped = true;
      cleanupDiscovered?.();
      cleanupFallback();
      style.remove();
    };
  }
  let disposed = false,
    busy = false;
  const corrected = new Set<string>();
  const archived=new Set<string>();
  const pending=new Set<string>();
  let archiveGeneration=0;
  const originalHide=store.getState().hideFromTrack;
  const hideConfirmed=(host:string,parent:string,ids:string[])=>{
    for(const id of ids)if(!setConfirmedArchiveVisibility(store,host,parent,id,true))originalHide(host,parent,[id]);
  };
  async function archiveRows(host:string,rows:Descriptor[]){
    const client=session.getState().sessions[host]?.client;if(!client)throw Error('Host connection unavailable');
    for(const provider of ['codex','opencode'] as const){
      const groups=new Map<string,Descriptor[]>();
      for(const row of rows.filter(r=>r.provider===provider&&r.status!=='running'))groups.set(row.parentAgentId,[...(groups.get(row.parentAgentId)||[]),row]);
      for(const [parentAgentId,children] of groups){
       for(let start=0;start<children.length;start+=5){
        const result=await client.invokePluginRpc('subagent-panel-fix','subagent-panel.archive',{provider,parentAgentId,ids:children.slice(start,start+5).map(r=>r.id)}) as {serverId:string;archivedIds:string[];errors:Array<{message:string}>};
        if(result.serverId!==host)throw Error('Archive response host mismatch');
        archiveGeneration++;
        for(const id of result.archivedIds)archived.add(host+'\0'+id);
        if(result.archivedIds.length)hideConfirmed(host,parentAgentId,result.archivedIds);
        if(result.errors.length)throw Error(result.errors.map(e=>e.message).join('; '));
       }
      }
    }
  }
  const persistentHide=(host:string,parentAgentId:string,ids:string[])=>{
    const rows=[...store.getState().descriptors].filter(([key,d])=>key.startsWith(host+'\0')&&d.parentAgentId===parentAgentId&&ids.includes(d.id)).map(([,d])=>d);
    void archiveRows(host,rows).catch(e=>window.alert('归档失败：'+e.message));
  };
  store.setState({hideFromTrack:persistentHide});
  function syncButtons() {
    if (disposed) return;
    try {
      const host = decodeURIComponent(document.location.pathname.match(/\/h\/([^/]+)\//)?.[1] ?? "");
      const state = store.getState();
      if (!(state?.descriptors instanceof Map)) return;
      for (const row of document.querySelectorAll<HTMLElement>(
        '[data-testid^="subagents-track-row-"]:is([role="button"],[role="menuitem"])',
      )) {
        const id = row.dataset.testid?.slice("subagents-track-row-".length);
        const matches = [...state.descriptors].filter(
          ([key, d]) => host && key.startsWith(host + "\0") && d.id === id,
        );
        let cluster = row.querySelector<HTMLElement>(".subagent-panel-actions");
        if (matches.length !== 1) {
          cluster?.remove();
          continue;
        }
        const [key, d] = matches[0];
        if (archived.has(host + "\0" + d.id)) {
          hideConfirmed(host, d.parentAgentId, [d.id]);
          continue;
        }
        if (cluster && cluster.dataset.subagentKey !== key) {
          cluster.remove();
          cluster = null;
        }
        if (!cluster) {
          cluster = document.createElement("div");
          cluster.className = "subagent-panel-actions";
          cluster.dataset.subagentKey = key;
          const createButton = (action: string, label: string, icon: string) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "subagent-panel-action";
            button.dataset.subagentAction = action;
            button.title = label;
            button.setAttribute("aria-label", label);
            button.innerHTML =
              '<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              icon +
              "</svg>";
            // Keep activation within this action rather than selecting the enclosing row.
            for (const type of ["click", "keydown", "keyup"])
              button.addEventListener(type, (event) => event.stopPropagation());
            cluster!.appendChild(button);
            return button;
          };
          const archive = createButton("archive", "归档子 Agent（保留会话记录）", ARCHIVE_ICON);
          archive.addEventListener("click", (event) => {
            event.stopPropagation();
            event.preventDefault();
            const current = store.getState().descriptors.get(key);
            if (current && current.status !== "running" && !pending.has(key)) {
              pending.add(key);
              archive.disabled = true;
              void archiveRows(host, [current]).catch(e => { window.alert("归档失败：" + e.message); }).finally(() => { pending.delete(key); scheduleButtons(); });
            }
          });
          row.firstElementChild?.appendChild(cluster);
        }
        const button = cluster.querySelector<HTMLButtonElement>('[data-subagent-action="archive"]');
        if (!button) continue;
        const running = d.status === "running" || pending.has(key);
        if (button.disabled !== running) button.disabled = running;
      }
    } catch (error) {
      warnOnce("syncButtons", "Sync buttons degraded:", error);
    }
  }
  async function refresh() {
    if (disposed || busy) return;
    busy = true;
    const observedGeneration=archiveGeneration;
    try {
      const observed = store.getState().descriptors;
      const groups = groupNativeStatusRequests(observed, corrected);
      for (const { host, provider, rows } of groups) {
        const client = session.getState().sessions[host]?.client;
        if (!client) continue;
        for (let start = 0; start < rows.length; start += 200) {
          const batch = rows.slice(start, start + 200);
          let reply: Reply;
          try {
            reply = (await client.invokePluginRpc(
              "subagent-panel-fix",
              "subagent-panel.task-state",
              { provider, ids: batch.map(([, d]) => d.id) },
            )) as Reply;
          } catch {
            continue;
          }
          if (disposed || reply.serverId !== host || reply.provider !== provider||observedGeneration!==archiveGeneration) continue;
          const states = new Map(reply.states.map((s) => [s.id, s]));
          if(reply.archivedIds){const ids=new Set(reply.archivedIds);for(const [,d] of batch){const key=host+'\0'+d.id;if(ids.has(d.id)){archived.add(key);hideConfirmed(host,d.parentAgentId,[d.id]);}else if(archived.delete(key)){setConfirmedArchiveVisibility(store,host,d.parentAgentId,d.id,false);}}}
          const changes: Correction[] = batch.flatMap(([key, d]) => {
            const state = states.get(d.id);
            return state ? [{ key, observed: d, status: state.status }] : [];
          });
          const current = store.getState().descriptors,
            next = reconcile(current, changes);
          if (next !== current) {
            // applyUpdate settles the child's timeline as well as updating its descriptor.
            for (const change of changes) {
              if (next.get(change.key) === current.get(change.key)) continue;
              const d = next.get(change.key)!;
              corrected.add(change.key);
              store.getState().applyUpdate(host, { kind: "upsert", subagent: d });
            }
          }
        }
      }
    } catch (error) {
      warnOnce("refresh", "Store refresh degraded:", error);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => void refresh(), 5_000);
  const visible = () => {
    if (document.visibilityState === "visible") void refresh();
  };
  document.addEventListener("visibilitychange", visible);
  let queued = false;
  const scheduleButtons = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      syncButtons();
    });
  };
  const observer = new MutationObserver(scheduleButtons);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-testid"],
  });
  const unsubscribe = store.subscribe(() => {
    try {
      const descriptors = store.getState()?.descriptors;
      if (descriptors instanceof Map) {
        for (const [key, d] of descriptors) {
          const host = key.split("\0")[0];
          if (archived.has(host + "\0" + d.id)) hideConfirmed(host, d.parentAgentId, [d.id]);
        }
      }
    } catch (error) {
      warnOnce("storeSubscribe", "Store subscription degraded:", error);
    }
    scheduleButtons();
    void refresh();
  });
  void refresh();
  syncButtons();
  return () => {
    disposed = true;
    const cleanups: Array<() => void> = [
      () => clearInterval(timer),
      () => unsubscribe(),
      () => observer.disconnect(),
      () => document.removeEventListener("visibilitychange", visible),
      () => {
        if (store.getState().hideFromTrack === persistentHide) {
          store.setState({ hideFromTrack: originalHide });
        }
      },
      () => {
        for (const b of document.querySelectorAll(".subagent-panel-actions")) b.remove();
      },
      () => style.remove(),
    ];
    for (const step of cleanups) {
      try {
        step();
      } catch {
      }
    }
  };
}
