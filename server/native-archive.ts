import { DatabaseSync } from "node:sqlite";
import { readdir, access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, delimiter } from "node:path";
export type Provider = "codex" | "opencode";
export interface NativeMetadata { id:string; parentId:string|null; archived:boolean }
export function metadataFromDatabase(path:string,provider:Provider,ids:string[]):NativeMetadata[] {
 const db=new DatabaseSync(path,{readOnly:true});
 try{return ids.flatMap(id=>{
  const row=db.prepare(provider==='codex'?'SELECT id,source,archived FROM threads WHERE id = ?':'SELECT id,parent_id,time_archived FROM session_v2 WHERE id = ?').get(id);
  if(!row)return [];
  let parentId:string|null=null;
  if(provider==='codex'){try{parentId=JSON.parse(String(row.source)).subagent?.thread_spawn?.parent_thread_id??null}catch{}}
  else parentId=typeof row.parent_id==='string'?row.parent_id:null;
  return [{id:String(row.id),parentId,archived:provider==='codex'?row.archived===1:row.time_archived!==null}];
 })}finally{db.close()}
}
export async function nativeDatabase(provider:Provider):Promise<string>{
 if(provider==='opencode')return join(process.env.XDG_DATA_HOME??join(homedir(),'.local','share'),'opencode','opencode.db');
 const root=process.env.CODEX_HOME??join(homedir(),'.codex');
 const versions=(await readdir(root)).filter(n=>/^state_\d+\.sqlite$/.test(n)).sort((a,b)=>Number(b.match(/\d+/)![0])-Number(a.match(/\d+/)![0]));
 if(!versions[0])throw Error('Codex native state database unavailable');
 return join(root,versions[0]);
}
export async function readNativeMetadata(provider:Provider,ids:string[]){return metadataFromDatabase(await nativeDatabase(provider),provider,ids)}
async function binary(provider:Provider){
 if(process.platform==='win32'){
  const roots=[...(process.env.APPDATA?[join(process.env.APPDATA,'npm')]:[]),...(process.env.PATH??'').split(delimiter)];
  for(const root of new Set(roots.filter(Boolean))){const npm=join(root,'node_modules');
  const paths=provider==='codex'?[join(npm,'@openai','codex','node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin','codex.exe')]:[join(npm,'@opencode','cli','bin','opencode.exe')];
  for(const p of paths){try{await access(p);return p}catch{}}
  }
 }
 for(const directory of (process.env.PATH??'').split(delimiter))for(const suffix of process.platform==='win32'?['.exe','.cmd']:['']){const p=join(directory,provider+suffix);try{await access(p);return p}catch{}}
 throw Error('Native '+provider+' CLI not found');
}
export async function archiveNative(provider:Provider,id:string){
 const command=await binary(provider);
 const args=provider==='codex'?['archive',id]:['api','PATCH','/api/session/'+id,'--data','{"archived":true}'];
 if(command.endsWith('.cmd')&&provider==='opencode')throw Error('Native OpenCode executable required for safe JSON arguments');
 await new Promise<void>((resolve,reject)=>execFile(command,args,{cwd:homedir(),windowsHide:true,shell:command.endsWith('.cmd'),timeout:30000,maxBuffer:1024*1024},(e)=>e?reject(Error('Native '+provider+' archive failed: '+e.message)):resolve()));
}
export async function archiveChildren(input:{provider:Provider;parentNativeId:string;ids:string[]},deps:{metadata:(ids:string[])=>Promise<NativeMetadata[]>;states:(ids:string[])=>Promise<Array<{id:string;status:string}>>;archive:(id:string)=>Promise<void>;parentLineage?:()=>Promise<string[]>}){
 const archivedIds:string[]=[],errors:Array<{id:string;message:string}>=[];
 let lineage:Promise<Set<string>>|undefined;
 const roots=()=>lineage??=(async()=>{
  const ids=input.provider==='codex'&&deps.parentLineage?await deps.parentLineage():[input.parentNativeId];
  if(ids[0]!==input.parentNativeId||ids.length>100||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9-]{36}$/i.test(id)))throw Error('Invalid verified parent lineage');
  return new Set(ids);
 })();
 for(const id of new Set(input.ids)){
  try{
   const valid=input.provider==='codex'?/^[a-f0-9-]{36}$/i.test(id):/^ses_[a-zA-Z0-9]+$/.test(id);
   if(!valid||id===input.parentNativeId)throw Error('Invalid child session ID');
   const meta=(await deps.metadata([id]))[0];if(!meta)throw Error('Native child session not found');
   const parents=input.provider==='codex'&&meta.parentId!==input.parentNativeId?await roots():new Set([input.parentNativeId]);
   if(parents.has(id))throw Error('Invalid child session ID');
   let parent=meta.parentId;const seen=new Set([id]);
   while(parent&&!parents.has(parent)&&!seen.has(parent)&&seen.size<100){seen.add(parent);parent=(await deps.metadata([parent]))[0]?.parentId??null}
   if(!parent||!parents.has(parent))throw Error('Child does not belong to this parent');
   if(!meta.archived){
    const state=(await deps.states([id])).find(s=>s.id===id);
    if(!state||!['completed','failed','canceled'].includes(state.status))throw Error('Child is running or its terminal state cannot be verified');
    await deps.archive(id);
   }
   if(!(await deps.metadata([id]))[0]?.archived)throw Error('Native archive state was not persisted');
   archivedIds.push(id);
  }catch(e){errors.push({id,message:e instanceof Error?e.message:String(e)})}
 }
 return {archivedIds,errors};
}
