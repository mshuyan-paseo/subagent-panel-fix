/// <reference lib="dom" />
/** Canonical compatibility runtime. Deployed as relative plugin code; no private IDs. */
export type CapabilityStatus = 'ok' | 'degraded' | 'unavailable' | 'waiting';
export interface Capability { owner:string; capability:string; status:CapabilityStatus; detail:string; checkedAt:number }
interface Registry { source?:Promise<string>; url?:string; results:Map<string,Promise<Record<string,unknown>>>; health:Map<string,Capability> }
const KEY=Symbol.for('paseo.plugin-compat.runtime.v1');
function registry():Registry {
 const root=globalThis as any;
 return root[KEY]??(root[KEY]={results:new Map(),health:new Map()});
}
export function reportCapability(owner:string,capability:string,status:CapabilityStatus,detail:string):void {
 registry().health.set(owner+':'+capability,{owner,capability,status,detail:detail.slice(0,240),checkedAt:Date.now()});
}
export function capabilitySnapshot():Capability[]{return [...registry().health.values()];}
export function findExportIds(source:string,names:readonly string[]):Record<string,number>|null {
 const result:Record<string,number>={};
 for(const name of names){
  if(!/^[A-Za-z_$][\w$]*$/.test(name))return null;
  const direct=new Set<number>(),getters=new Set<number>();
  for(const [pattern,ids]of [[new RegExp(`\\b([\\w$]+)\\.${name}\\s*=`,'g'),direct],[new RegExp(`Object\\.defineProperty\\(\\s*([\\w$]+)\\s*,["']${name}["']`,'g'),getters]] as const){
   for(const match of source.matchAll(pattern)){
    const start=source.lastIndexOf('__d(',match.index);if(start<0)continue;
    const next=source.indexOf('__d(',match.index!+match[0].length),body=source.slice(start,next<0?undefined:next);
    const params=body.match(/^__d\(\s*function\s*\(([^)]*)\)/)?.[1].split(',').map(p=>p.trim());
    if(params?.[5]!==match[1])continue;
    const tail=body.match(/\},\s*(\d+)\s*,\s*\[[\d,\s]*\]\s*\);?\s*$/);if(tail)ids.add(Number(tail[1]));
   }
  }
  const ids=direct.size?direct:getters;if(ids.size!==1)return null;result[name]=[...ids][0];
 }
 return result;
}
export function currentBuild():string {
 if(typeof document==='undefined')return 'native';
 return Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]')).map(s=>s.src).find(s=>/\/_expo\/static\/js\/web\/index-[a-f\d]+\.js/.test(s))?.split('/').pop()??'unknown';
}
async function loadedSource():Promise<string>{
 if(typeof document==='undefined'||typeof fetch!=='function')throw Error('当前平台没有 Web 模块运行时');
 const state=registry(),location=new URL(document.location.href);
 for(const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'))){
  const url=new URL(script.src,document.baseURI);
  if(url.protocol!==location.protocol||url.host!==location.host||!/\/_expo\/static\/js\/web\/index-[a-f\d]+\.js$/.test(url.pathname))continue;
  if(state.url!==url.href){state.url=url.href;state.source=undefined;state.results.clear();}
  if(!state.source)state.source=(async()=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);try{const res=await fetch(url.href,{signal:controller.signal});if(!res.ok)throw Error('应用模块目录读取失败');const length=Number(res.headers.get('content-length')??0);if(length>50000000)throw Error('应用模块目录超出上限');const text=await res.text();if(text.length>50000000)throw Error('应用模块目录超出上限');return text;}finally{clearTimeout(timer)}})().catch(e=>{state.source=undefined;throw e});
  return state.source;
 }
 throw Error('无法识别当前应用的模块目录');
}
export async function discoverExports(owner:string,names:readonly string[],validate:(value:Record<string,unknown>)=>boolean):Promise<Record<string,unknown>>{
 const state=registry(),key=owner+':'+names.join(',');
 reportCapability(owner,'module-bridge','waiting','正在检查当前客户端能力');
 try{
  let pending=state.results.get(key);
  if(!pending){pending=(async()=>{const source=await loadedSource(),ids=findExportIds(source,names);if(!ids)throw Error('所需导出缺失或存在歧义');const require=(globalThis as any).__r;if(typeof require!=='function')throw Error('模块运行时不可用');const values:Record<string,unknown>={};for(const name of names)values[name]=require(ids[name])?.[name];return values;})();state.results.set(key,pending);}
  const result=await pending;if(!validate(result))throw Error('客户端能力结构校验失败');reportCapability(owner,'module-bridge','ok','当前客户端能力校验通过');return result;
 }catch(e){state.results.delete(key);reportCapability(owner,'module-bridge','unavailable',e instanceof Error?e.message:'能力检查失败');throw e;}
}
