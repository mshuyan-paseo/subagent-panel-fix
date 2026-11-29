import {
  isNativeRowFinished,
  nativeRowStatus,
  nativeManagedAddress,
  nativeRowKey,
  type NativeRow,
  type NativeTrackProps,
} from "./native-host";
type Provider = "codex" | "opencode";
interface Reply {
  serverId: string;
  provider: Provider;
  archivedIds?:string[];
  states: Array<{ id: string; status: string; timestamp: string }>;
}
export class NativePanelSession {
  private current?: NativeTrackProps;
  private overrides = new Map<string, { source: NativeRow; status: string }>();
  private hidden = new Set<string>();
  private pending = new Set<string>();
  private archiveGeneration=0;
  error = '';
  private disposed = false;
  private busy = false;
  private revision = 0;
  private snapshot: NativeRow[] = [];
  private signature = "";
  private listeners = new Set<() => void>();
  private deadlineCancels = new Set<() => void>();
  constructor(
    readonly scope: { serverId: string; agentId: string },
    private request: (input: { provider: Provider; ids: string[] }) => Promise<Reply>,
    private archiveRequest?: (input:{parentAgentId:string;provider:Provider;ids:string[]})=>Promise<{serverId:string;archivedIds:string[];errors:Array<{id:string;message:string}>}>,
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getRevision = () => this.revision;
  rows = () => this.snapshot;
  isArchiving = () => this.pending.size > 0;
  isArchivePending = (row: NativeRow) => this.pending.has(nativeRowKey(row));
  pendingArchiveCount = () => this.pending.size;
  private bounded<T>(request: Promise<T>, milliseconds: number, message: string): Promise<T> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.deadlineCancels.delete(cancel);
        if (error !== undefined) reject(error);
        else resolve(value as T);
      };
      const cancel = () => finish(new Error('会话面板已关闭'));
      const timer = setTimeout(() => finish(new Error(message)), milliseconds);
      this.deadlineCancels.add(cancel);
      request.then(value => finish(undefined, value), error => finish(error));
    });
  }
  private notify(): void {
    if (this.disposed) return;
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  bind(track: NativeTrackProps): void {
    if (this.disposed || track.serverId !== this.scope.serverId) return;
    this.current = track;
    const ids = new Set(track.rows.map(nativeRowKey));
    for (const key of this.overrides.keys()) if (!ids.has(key)) this.overrides.delete(key);
    this.update();
  }
  private update(): void {
    if (this.disposed || !this.current) return;
    const rows: NativeRow[] = [];
    for (const source of this.current.rows) {
      const key = nativeRowKey(source),
        override = this.overrides.get(key);
      const row = override?.source === source ? { ...source, status: override.status } : source;
      if (!this.hidden.has(key)) rows.push(row);
    }
    const signature = JSON.stringify(
      rows.map((r) => [
        nativeRowKey(r),
        r.provider,
        r.status,
        r.turn?.phase,
        r.title,
        r.description,
        r.subtitle,
      ]),
    );
    if (signature === this.signature) return;
    this.signature = signature;
    this.snapshot = rows;
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  async refresh(): Promise<void> {
    if (this.disposed || this.busy || !this.current) return;
    this.busy = true;
    const observed = this.current.rows;
    const observedGeneration=this.archiveGeneration;
    try {
      for (const provider of ["codex", "opencode"] as const) {
        const rows = observed.filter((r) => r.kind === "provider" && r.provider === provider);
        for (let i = 0; i < rows.length; i += 200) {
          const batch = rows.slice(i, i + 200);
          if (!batch.length) continue;
          let reply: Reply;
          try {
            reply = await this.bounded(
              this.request({ provider, ids: batch.map((r) => r.id) }),
              15_000, '读取子 Agent 状态超时',
            );
          } catch {
            continue;
          }
          if (
            this.disposed ||
            this.current?.rows !== observed ||
            reply.serverId !== this.scope.serverId ||
            reply.provider !== provider
            || observedGeneration!==this.archiveGeneration
          )
            continue;
          const states = new Map(reply.states.map((s) => [s.id, s.status]));
          const archived=new Set(reply.archivedIds??[]);
          for (const source of batch) {
            if(reply.archivedIds){if(archived.has(source.id))this.hidden.add(nativeRowKey(source));else this.hidden.delete(nativeRowKey(source));}
            const status = states.get(source.id);
            if (status && ["running", "completed", "failed", "canceled"].includes(status))
              this.overrides.set(nativeRowKey(source), { source, status });
          }
        }
      }
      this.update();
    } finally {
      this.busy = false;
    }
  }
  private actionRow(target: string | NativeRow): NativeRow | undefined {
    const rows = typeof target === "string"
      ? this.snapshot.filter((row) => row.id === target)
      : this.snapshot.filter((row) => nativeRowKey(row) === nativeRowKey(target));
    return rows.length === 1 ? rows[0] : undefined;
  }
  open(target: string | NativeRow): void {
    if (this.disposed) return;
    const row = this.actionRow(target);
    if (!row || !this.current) return;
    if (row.kind === "provider") {
      if (row.parentAgentId === this.scope.agentId)
        this.current.onOpenProviderSubagent(row.parentAgentId, row.id);
    } else {
      const address = nativeManagedAddress(row);
      if (address) this.current.onOpenSubagent(address);
    }
  }
  archive(target: string | NativeRow): boolean {
    if (this.disposed) return false;
    const row = this.actionRow(target);
    if (!row || !this.current) return false;
    if (row.kind === "paseo") {
      const address = nativeManagedAddress(row);
      if (!address) return false;
      this.current.onArchiveSubagent(address);
      return true;
    }
    // A host render may replace the descriptor between painting and pressing.
    // Preserve the clicked row's identity; the server verifies its current native
    // state before any archive, including a genuine task that has restarted.
    const requested = isNativeRowFinished(row) ? row :
      typeof target !== "string" && isNativeRowFinished(target) ? target : undefined;
    if (!requested) return false;
    return this.queueArchive([requested]);
  }
  private queueArchive(rows:NativeRow[]):boolean {
    if(this.isArchiving()||!this.archiveRequest||rows.some(r=>r.provider!=='codex'&&r.provider!=='opencode'))return false;
    let queued=false;
    for(const provider of ['codex','opencode'] as const){
      const selected=rows.filter(r=>r.kind==='provider'&&r.provider===provider&&isNativeRowFinished(r)&&!this.pending.has(nativeRowKey(r)));
      if(!selected.length)continue;
      queued=true;
      selected.forEach(r=>this.pending.add(nativeRowKey(r)));this.error='';
      this.notify();
      void (async()=>{for(let start=0;start<selected.length;start+=5){
        const batch=selected.slice(start,start+5);
        // The server may spend up to 30 seconds on each of five native archives.
        // A lost reply must release the UI without retrying an uncertain write.
        const reply=await this.bounded(
          this.archiveRequest!({parentAgentId:this.scope.agentId,provider,ids:batch.map(r=>r.id)}),
          180_000, '归档确认超时，正在核对真实状态；请重试尚未归档的项目',
        );
        if(this.disposed)return;
        if(reply.serverId!==this.scope.serverId)throw Error('Archive response came from a different host');
        this.archiveGeneration++;
        for(const row of batch){
          if(reply.archivedIds.includes(row.id))this.hidden.add(nativeRowKey(row));
          this.pending.delete(nativeRowKey(row));
        }
        if(reply.errors.length)this.error=reply.errors.map(e=>e.message).join('; ');
        const missing=batch.filter(row=>!reply.archivedIds.includes(row.id)&&!reply.errors.some(error=>error.id===row.id));
        if(missing.length)this.error='归档结果缺少确认，请重试；会话记录已保留';
        this.update();
        this.notify();
      }})().catch(e=>{this.error=e instanceof Error?e.message:String(e)}).finally(async()=>{
        selected.forEach(r=>this.pending.delete(nativeRowKey(r)));this.update();this.notify();
        // Reconcile real state on both success and failure, so a restarted task
        // changes back to running rather than keeping a completed archive button.
        await this.refresh();
      });
    }
    return queued;
  }
  archiveFinished(displayedRows: NativeRow[] = this.snapshot): void {
    if (!this.current || this.disposed) return;
    const finished = displayedRows.filter(row=>this.actionRow(row)&&isNativeRowFinished(row));
    this.queueArchive(finished.filter(row=>row.kind==='provider'));
    const managed = finished.filter((row) => row.kind === "paseo");
    const addresses = managed.flatMap((row) => {
      const address = nativeManagedAddress(row);
      return address ? [address] : [];
    });
    if (addresses.length) {
      if (this.current.onArchiveFinished && addresses.length === managed.length && finished.every(row=>row.kind==='paseo')) this.current.onArchiveFinished();
      else
        for (const address of addresses) this.current.onArchiveSubagent(address);
    }
    this.update();
  }
  dispose(): void {
    this.disposed = true;
    for (const cancel of [...this.deadlineCancels]) cancel();
    this.pending.clear();
    this.listeners.clear();
    this.current = undefined;
    this.overrides.clear();
    this.hidden.clear();
  }
}
