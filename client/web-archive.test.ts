import{expect,test,vi}from'vitest';import{findWebTrack,installPanelFix,panelCss,setConfirmedArchiveVisibility,shouldHideArchivedHeader}from'./web';
test('confirmed native archive beats a stale running descriptor and external unarchive clears only its own address',()=>{const state={hiddenFromTrack:new Set(['other\0parent\0old'])};const store={getState:()=>state as any,setState:(v:any)=>Object.assign(state,v)};expect(setConfirmedArchiveVisibility(store,'host','parent','old',true)).toBe(true);expect(state.hiddenFromTrack.has('host\0parent\0old')).toBe(true);expect(setConfirmedArchiveVisibility(store,'host','parent','old',false)).toBe(true);expect([...state.hiddenFromTrack]).toEqual(['other\0parent\0old'])});
test('desktop 0.14 menuitem rows and earlier button rows both receive archive controls',()=>{const css=panelCss({muted:'#999',foreground:'#fff',hover:'#333',compact:false});expect(css).toContain('[role="menuitem"]');expect(css).toContain('[role="button"]')});
test('finds a Paseo 0.15 track from a DOM fiber when internal store modules changed',()=>{
 const trackProps={serverId:'host',rows:[{kind:'provider',id:'old',provider:'codex',status:'completed',parentAgentId:'parent'}],onOpenSubagent(){},onOpenProviderSubagent(){},onArchiveSubagent(){},sheetTabFor(){return null}};
 const scope={memoizedProps:{serverId:'host',agentId:'parent'}};const track={return:scope,memoizedProps:trackProps};const row={return:track,memoizedProps:{}};
 expect(findWebTrack(row)).toMatchObject({agentId:'parent',props:trackProps});
});
test('hides the track header only when every provider row is archived',()=>{
 const rows=[{kind:'provider',id:'a',provider:'codex',status:'canceled',parentAgentId:'parent'},{kind:'provider',id:'b',provider:'codex',status:'completed',parentAgentId:'parent'}];
 expect(shouldHideArchivedHeader(rows,new Set(['a']))).toBe(false);
 expect(shouldHideArchivedHeader(rows,new Set(['a','b']))).toBe(true);
 expect(shouldHideArchivedHeader([{...rows[0],kind:'paseo'}],new Set(['a']))).toBe(false);
});
function fixture(){
 let resolve!:(x:any)=>void;const hidden:any[]=[];const rpc=vi.fn(()=>new Promise(r=>{resolve=r}));
 const descriptors=new Map([['host\0parent\0old',{id:'old',parentAgentId:'parent',provider:'codex',status:'completed',updatedAt:''}]]);
 const hide=(...args:any[])=>hidden.push(args);const state={descriptors,timelines:new Map(),applyUpdate:vi.fn(),hideFromTrack:hide};
 const store={getState:()=>state,setState:(s:any)=>Object.assign(state,s),subscribe:()=>()=>{}};
 const session={getState:()=>({sessions:{host:{client:{invokePluginRpc:rpc}}}})};
 const alert=vi.fn(),remove=vi.fn();
 vi.stubGlobal('window',{alert});vi.stubGlobal('document',{createElement:()=>({style:{},remove}),head:{appendChild(){}},body:{},location:{pathname:'/h/host/workspace/w'},querySelectorAll:()=>[],addEventListener(){},removeEventListener(){},visibilityState:'visible'});
 vi.stubGlobal('MutationObserver',class{observe(){}disconnect(){}});
 const cleanup=installPanelFix({muted:'#999',foreground:'#fff',hover:'#333',compact:false},undefined,undefined,{store,session});
 return{state,hidden,rpc,alert,hide,cleanup,reply:(value:any)=>resolve(value)};
}
test('desktop bulk hide path calls real archive and hides only after server confirmation',async()=>{
 const f=fixture();try{
  // Initial status sync.
  f.reply({serverId:'host',provider:'codex',states:[],archivedIds:[]});await new Promise(r=>setTimeout(r,0));
  f.state.hideFromTrack('host','parent',['old']);expect(f.hidden).toEqual([]);
  expect(f.rpc).toHaveBeenLastCalledWith('subagent-panel-fix','subagent-panel.archive',{provider:'codex',parentAgentId:'parent',ids:['old']});
  f.reply({serverId:'host',archivedIds:['old'],errors:[]});await new Promise(r=>setTimeout(r,0));expect(f.hidden).toEqual([['host','parent',['old']]]);
 }finally{f.cleanup();expect(f.state.hideFromTrack).toBe(f.hide);vi.unstubAllGlobals()}
});
test('desktop archive failure keeps the row and reports the error',async()=>{const f=fixture();try{f.reply({serverId:'host',provider:'codex',states:[]});await new Promise(r=>setTimeout(r,0));f.state.hideFromTrack('host','parent',['old']);f.reply({serverId:'host',archivedIds:[],errors:[{id:'old',message:'running'}]});await new Promise(r=>setTimeout(r,0));expect(f.hidden).toEqual([]);expect(f.alert).toHaveBeenCalledWith('归档失败：running')}finally{f.cleanup();vi.unstubAllGlobals()}});
