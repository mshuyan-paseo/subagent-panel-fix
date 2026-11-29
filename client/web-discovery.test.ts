import { expect, test } from "vitest";
import { discoverStoreModuleIds } from "./web-discovery";

const moduleSource = (id: number, name: string) =>
  `__d(function(g,r,i,a,m,e,d){Object.defineProperty(e,"${name}",{enumerable:true,get:function(){return store}})},${id},[1,2,3]);\n`;

test("discovers store exports from the current app bundle instead of fixed release module ids", () => {
  const source = moduleSource(4868, "useProviderSubagentStore") + moduleSource(3402, "useSessionStore");
  expect(discoverStoreModuleIds(source)).toEqual([[4868, 3402]]);
  expect(discoverStoreModuleIds(source.replaceAll("4868", "7654").replaceAll("3402", "2345")))
    .toEqual([[7654, 2345]]);
});

test("refuses missing, ambiguous or non-Metro exports", () => {
  expect(discoverStoreModuleIds('const useProviderSubagentStore = {};')).toEqual([]);
  expect(discoverStoreModuleIds(moduleSource(4, "useProviderSubagentStore"))).toEqual([]);
  expect(discoverStoreModuleIds(moduleSource(4, "useProviderSubagentStore") + moduleSource(5, "useProviderSubagentStore") + moduleSource(6, "useSessionStore"))).toEqual([]);
});
