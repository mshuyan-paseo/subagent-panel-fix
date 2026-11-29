import { expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { forkParentFromMetadata, readCodexParentLineage, resolveForkLineage } from "./native-lineage";
const current="11111111-1111-4111-8111-111111111111",middle="22222222-2222-4222-8222-222222222222",old="33333333-3333-4333-8333-333333333333";
const meta=(id:string,parent?:unknown)=>JSON.stringify({type:"session_meta",payload:{id,...(parent===undefined?{}:{forked_from_id:parent})}});
test("proves two successive native forks without trusting a caller-supplied root",async()=>{
 const links=new Map([[current,middle],[middle,old]]);
 expect(await resolveForkLineage(current,async id=>links.get(id)??null)).toEqual([current,middle,old]);
});
test("rejects cycles, malformed IDs and excessive ancestry",async()=>{
 await expect(resolveForkLineage(current,async()=>current)).rejects.toThrow();
 await expect(resolveForkLineage(current,async()=>"untrusted")).rejects.toThrow();
 await expect(resolveForkLineage(current,async id=>`${String(Number(id.slice(0,8))+1).padStart(8,"0")}-1111-4111-8111-111111111111`)).rejects.toThrow();
});
test("metadata must belong to the exact requested native thread",()=>{
 expect(forkParentFromMetadata(meta(current,middle),current)).toBe(middle);
 expect(forkParentFromMetadata(meta(old),old)).toBe(null);
 for(const text of [meta(old,middle),meta(current,current),meta(current,"../../secret"),'{"type":"event_msg"}',"not json"])
  expect(()=>forkParentFromMetadata(text,current)).toThrow();
});
test("reads bounded provider metadata from the database without editing it",async()=>{
 const home=await mkdtemp(join(tmpdir(),"fork-proof-"));
 try{
  await mkdir(join(home,"sessions"));await mkdir(join(home,"archived_sessions"));
  const dbPath=join(home,"state.sqlite"),db=new DatabaseSync(dbPath);
  db.exec("CREATE TABLE threads(id TEXT,rollout_path TEXT)");
  for(const [id,parent,folder] of [[current,middle,"sessions"],[middle,old,"sessions"],[old,undefined,"archived_sessions"]] as const){
   const file=join(home,folder,id+".jsonl");await writeFile(file,meta(id,parent)+"\n{\"task\":\"do not read\"}\n");
   db.prepare("INSERT INTO threads VALUES(?,?)").run(id,file);
  }
  const before=db.prepare("SELECT * FROM threads").all();
  expect(await readCodexParentLineage(current,dbPath,home)).toEqual([current,middle,old]);
  expect(db.prepare("SELECT * FROM threads").all()).toEqual(before);
  await writeFile(join(home,"sessions",current+".jsonl"),meta(middle,old));
  await expect(readCodexParentLineage(current,dbPath,home)).rejects.toThrow("does not match");
  const outside=join(home,"outside.jsonl");await writeFile(outside,meta(current));
  db.prepare("UPDATE threads SET rollout_path=? WHERE id=?").run(outside,current);
  await expect(readCodexParentLineage(current,dbPath,home)).rejects.toThrow("outside");
  db.prepare("UPDATE threads SET rollout_path=? WHERE id=?").run(join(home,"sessions",current+".jsonl"),current);
  await writeFile(join(home,"sessions",current+".jsonl")," ".repeat(1024*1024+2));
  await expect(readCodexParentLineage(current,dbPath,home)).rejects.toThrow("exceeds");
  db.close();
 }finally{await rm(home,{recursive:true,force:true})}
});
