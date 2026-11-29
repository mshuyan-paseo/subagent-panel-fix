import{expect,test,vi}from'vitest';import{NativePanelSession}from'./native-session';import type{NativeRow,NativeTrackProps}from'./native-host';
const child=(id='old'):NativeRow=>({kind:'provider',id,parentAgentId:'parent',provider:'codex',status:'completed'});
const track=(rows:NativeRow[]):NativeTrackProps=>({serverId:'host',rows,onOpenSubagent(){},onOpenProviderSubagent(){},onArchiveSubagent(){}});
const flush=()=>new Promise(r=>setTimeout(r,0));

test('a lost archive reply releases pending rows, reconciles persisted state and stops unsent batches',async()=>{
 vi.useFakeTimers();
 let calls=0;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[],archivedIds:['child-0']}),()=>{calls++;return new Promise(()=>{})});
 try{
  s.bind(track(Array.from({length:7},(_,i)=>child('child-'+i))));
  s.archiveFinished();expect(s.pendingArchiveCount()).toBe(7);
  await vi.advanceTimersByTimeAsync(180001);
  expect(s.isArchiving()).toBe(false);expect(calls).toBe(1);
  expect(s.error).toContain('超时');
  expect(s.rows().map(r=>r.id)).toEqual(['child-1','child-2','child-3','child-4','child-5','child-6']);
 }finally{s.dispose();vi.useRealTimers()}
});

test('a lost status reply cannot permanently prevent later authoritative refreshes',async()=>{
 vi.useFakeTimers();let calls=0;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},()=>++calls===1?new Promise(()=>{}):Promise.resolve({serverId:'host',provider:'codex',states:[],archivedIds:['old']}));
 try{
  s.bind(track([child()]));void s.refresh();
  await vi.advanceTimersByTimeAsync(15001);
  await s.refresh();expect(calls).toBe(2);expect(s.rows()).toEqual([]);
 }finally{s.dispose();vi.useRealTimers()}
});

test('late archive replies after timeout cannot hide rows without authoritative confirmation',async()=>{
 vi.useFakeTimers();let reply!:(value:any)=>void,persisted=false;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[],archivedIds:persisted?['old']:[]}),()=>new Promise(resolve=>{reply=resolve}));
 try{
  s.bind(track([child()]));s.archive('old');await vi.advanceTimersByTimeAsync(180001);
  expect(s.isArchiving()).toBe(false);expect(s.rows()).toHaveLength(1);
  reply({serverId:'host',archivedIds:['old'],errors:[]});await vi.advanceTimersByTimeAsync(0);
  expect(s.rows()).toHaveLength(1);
  persisted=true;await s.refresh();expect(s.rows()).toEqual([]);
 }finally{s.dispose();vi.useRealTimers()}
});

test('disposing a panel cancels its deadlines and releases its pending state',async()=>{
 vi.useFakeTimers();
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},()=>new Promise(()=>{}),()=>new Promise(()=>{}));
 try{
  s.bind(track([child()]));s.archive('old');void s.refresh();
  expect(vi.getTimerCount()).toBe(2);s.dispose();await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);expect(s.isArchiving()).toBe(false);
 }finally{s.dispose();vi.useRealTimers()}
});
test('new child and replacement descriptor cannot resurrect a confirmed native archive; remount refetches canonical state',async()=>{
 const persisted=new Set<string>();const status=async(input:any)=>({serverId:'host',provider:input.provider,states:[],archivedIds:input.ids.filter((id:string)=>persisted.has(id))});
 const archive=async(input:any)=>{input.ids.forEach((id:string)=>persisted.add(id));return{serverId:'host',archivedIds:input.ids,errors:[]}};
 const a=new NativePanelSession({serverId:'host',agentId:'parent'},status,archive);a.bind(track([child()]));expect(a.archive('old')).toBe(true);await flush();expect(a.rows()).toEqual([]);
 a.bind(track([{...child(),status:'running'},child('new')]));expect(a.rows().map(r=>r.id)).toEqual(['new']);await a.refresh();expect(a.rows().map(r=>r.id)).toEqual(['new']);a.dispose();
 const b=new NativePanelSession({serverId:'host',agentId:'parent'},status,archive);b.bind(track([child(),child('new')]));await b.refresh();expect(b.rows().map(r=>r.id)).toEqual(['new']);b.dispose();
});
test('failed or wrong-host archive does not hide a child and exposes error',async()=>{for(const wrong of [false,true]){const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[]}),async()=>({serverId:wrong?'other':'host',archivedIds:wrong?['old']:[],errors:wrong?[]:[{id:'old',message:'running'}]}));s.bind(track([child()]));s.archive('old');await flush();expect(s.rows()).toHaveLength(1);expect(s.error).not.toBe('');s.dispose()}});
test('late pre-archive status reply cannot resurrect a confirmed archive',async()=>{let resolve!:(x:any)=>void;const s=new NativePanelSession({serverId:'host',agentId:'parent'},()=>new Promise(r=>{resolve=r}),async()=>({serverId:'host',archivedIds:['old'],errors:[]}));s.bind(track([child()]));const pending=s.refresh();s.archive('old');await flush();resolve({serverId:'host',provider:'codex',states:[],archivedIds:[]});await pending;expect(s.rows()).toEqual([]);s.dispose()});
test('large native bulk operations are bounded and mixed lists never invoke the host temporary-hide bulk callback',async()=>{const batches:number[]=[];const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[]}),async input=>{batches.push(input.ids.length);return{serverId:'host',archivedIds:input.ids,errors:[]}});let bulk=0,managed=0;s.bind({...track([...Array.from({length:13},(_,i)=>child(String(i))),{kind:'paseo',id:'managed',provider:'codex',status:'idle',turn:{phase:'closed'},address:{serverId:'host',agentId:'managed'}}]),onArchiveFinished(){bulk++},onArchiveSubagent(){managed++}});s.archiveFinished();await flush();expect(batches).toEqual([5,5,3]);expect(bulk).toBe(0);expect(managed).toBe(1);s.dispose()});
test('metadata unavailability preserves a confirmed archive',async()=>{const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[]}),async()=>({serverId:'host',archivedIds:['old'],errors:[]}));s.bind(track([child()]));s.archive('old');await flush();await s.refresh();expect(s.rows()).toEqual([]);s.dispose()});

test('a completed row captured by the rendered button is not silently ignored after a stale host rebind',async()=>{
 let calls=0;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[{id:'old',status:'completed',timestamp:'now'}]}),async()=>{calls++;return{serverId:'host',archivedIds:['old'],errors:[]}});
 s.bind(track([child()]));const displayed=s.rows()[0];
 s.bind(track([{...child(),status:'running'}]));
 expect(s.archive(displayed)).toBe(true);await flush();expect(calls).toBe(1);expect(s.rows()).toEqual([]);s.dispose();
});

test('archive receipt gaps are reported and refresh real running state instead of leaving a completed button with no result',async()=>{
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[{id:'old',status:'running',timestamp:'later'}]}),async()=>({serverId:'host',archivedIds:[],errors:[]}));
 s.bind(track([child()]));s.archive('old');await flush();
 expect(s.error).not.toBe('');expect(s.rows()[0].status).toBe('running');s.dispose();
});

test('pending archive exposes progress, preserves rows until confirmed and rejects duplicate submissions',async()=>{
 let finish!:(reply:any)=>void,calls=0;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[]}),()=>{calls++;return new Promise(resolve=>{finish=resolve})});
 s.bind(track([child()]));const displayed=s.rows()[0];s.archive(displayed);
 expect(s.isArchiving()).toBe(true);expect(s.isArchivePending(displayed)).toBe(true);expect(s.rows()).toHaveLength(1);
 expect(s.archive(displayed)).toBe(false);expect(calls).toBe(1);
 finish({serverId:'host',archivedIds:['old'],errors:[]});await flush();expect(s.isArchiving()).toBe(false);expect(s.rows()).toEqual([]);s.dispose();
});

test('bulk uses the completed rows actually shown and a restarted native task stays visible as running',async()=>{
 let calls=0;
 const s=new NativePanelSession({serverId:'host',agentId:'parent'},async()=>({serverId:'host',provider:'codex',states:[{id:'old',status:'running',timestamp:'later'}]}),async()=>{calls++;return{serverId:'host',archivedIds:[],errors:[{id:'old',message:'Child is running'}]}});
 s.bind(track([child()]));const displayed=s.rows();s.bind(track([{...child(),status:'running'}]));
 s.archiveFinished(displayed);await flush();expect(calls).toBe(1);expect(s.rows()).toHaveLength(1);expect(s.rows()[0].status).toBe('running');expect(s.error).toBe('Child is running');s.dispose();
});
