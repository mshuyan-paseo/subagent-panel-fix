import {expect,test} from 'vitest';
import {archiveChildren,metadataFromDatabase,type NativeMetadata} from './native-archive';
import {DatabaseSync} from 'node:sqlite';import{mkdtemp,rm}from'node:fs/promises';import{join}from'node:path';import{tmpdir}from'node:os';
const id='11111111-1111-4111-8111-111111111111',parent='22222222-2222-4222-8222-222222222222';
function fixture(){let row:NativeMetadata={id,parentId:parent,archived:false};let calls=0;return{row,deps:{metadata:async(ids:string[])=>ids.includes(id)?[row]:[],states:async()=>[{id,status:'completed'}],archive:async()=>{calls++;row.archived=true}},calls:()=>calls}}
test('native archive persists before success, survives a new service, and is idempotent',async()=>{const f=fixture();const input={provider:'codex' as const,parentNativeId:parent,ids:[id]};expect(await archiveChildren(input,f.deps)).toEqual({archivedIds:[id],errors:[]});expect(f.row.archived).toBe(true);expect(await archiveChildren(input,f.deps)).toEqual({archivedIds:[id],errors:[]});expect(f.calls()).toBe(1)});

test('archives inherited children only through server-verified fork ancestry',async()=>{
 const f=fixture(),old='33333333-3333-4333-8333-333333333333';f.row.parentId=old;
 const deps={...f.deps,parentLineage:async()=>[parent,old]};
 expect(await archiveChildren({provider:'codex',parentNativeId:parent,ids:[id]},deps)).toEqual({archivedIds:[id],errors:[]});
 expect(f.row.archived).toBe(true);expect(f.calls()).toBe(1);
});
test('fork ancestry never authorizes a root, unrelated branch, running child or unknown state',async()=>{
 const old='33333333-3333-4333-8333-333333333333';
 for(const mode of ['unrelated','root','running','unknown','unproven']){
  const f=fixture();f.row.parentId=mode==='unrelated'?'44444444-4444-4444-8444-444444444444':old;
  if(mode==='running')f.deps.states=async()=>[{id,status:'running'}];
  if(mode==='unknown')f.deps.states=async()=>[];
  const deps={...f.deps,parentLineage:async()=>{if(mode==='unproven')throw Error('Fork lineage unavailable');return[parent,old]}};
  const r=await archiveChildren({provider:'codex',parentNativeId:parent,ids:[mode==='root'?old:id]},deps);
  expect(r.archivedIds).toEqual([]);expect(r.errors).toHaveLength(1);expect(f.calls()).toBe(0);
 }
});
test('rejects wrong parent, root, injected IDs, running and unknown terminal states',async()=>{
 for(const mode of ['parent','root','id','running','unknown']){const f=fixture();if(mode==='parent')f.row.parentId='different';if(mode==='running')f.deps.states=async()=>[{id,status:'running'}];if(mode==='unknown')f.deps.states=async()=>[];const ids=[mode==='root'?parent:mode==='id'?'x&echo test':id];const r=await archiveChildren({provider:'codex',parentNativeId:parent,ids},f.deps);expect(r.archivedIds).toEqual([]);expect(r.errors).toHaveLength(1);expect(f.calls()).toBe(0)}
});
test('a command receipt without persisted native state is a failure; failures preserve rows',async()=>{const f=fixture();f.deps.archive=async()=>{};expect((await archiveChildren({provider:'codex',parentNativeId:parent,ids:[id]},f.deps)).errors[0].message).toContain('not persisted');f.deps.archive=async()=>{throw Error('permission denied')};expect((await archiveChildren({provider:'codex',parentNativeId:parent,ids:[id]},f.deps)).errors[0].message).toBe('permission denied')});
test('canonical SQLite archive state supports Codex and OpenCode without editing the database',async()=>{const dir=await mkdtemp(join(tmpdir(),'native-archive-'));try{const p=join(dir,'state.sqlite');const db=new DatabaseSync(p);db.exec('CREATE TABLE threads(id TEXT,source TEXT,archived INTEGER);CREATE TABLE session_v2(id TEXT,parent_id TEXT,time_archived INTEGER)');db.prepare('INSERT INTO threads VALUES(?,?,?)').run(id,JSON.stringify({subagent:{thread_spawn:{parent_thread_id:parent}}}),1);db.prepare('INSERT INTO session_v2 VALUES(?,?,?)').run('ses_child','ses_parent',123);db.close();expect(metadataFromDatabase(p,'codex',[id])).toEqual([{id,parentId:parent,archived:true}]);expect(metadataFromDatabase(p,'opencode',['ses_child'])).toEqual([{id:'ses_child',parentId:'ses_parent',archived:true}])}finally{await rm(dir,{recursive:true,force:true})}});
