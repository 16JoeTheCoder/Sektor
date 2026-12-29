# Sektor v2.5.0 Handoff

## `packages/core/src/host.ts` (`@sektor/core`)
```ts
type C={waitUntil(p:Promise<unknown>):void};type E=Record<string,unknown>;type H=(r:Request,e:E,c:C)=>Promise<Response|null>;
interface HostAdminPanel{id:string;label:string;group?:string;icon?:string;requiredRole?:Role;requiredHostRoles?:string[];mode:"iframe"|"react";src?:string;popoutUrl?:string;iframeAllow?:string;order?:number}
interface HostMcpAction{namespace:string;name:string;description:string;kind:"read"|"write";inputSchema:E;requiredRole?:Role;handler:(a:E,e:E,c:C)=>Promise<unknown>}
interface HostAuthIdentity{email:string;name?:string;sektorRole:Role;hostRoles:string[];provider:"cf-access"|"custom"}
interface HostEdgeCachePolicy{shouldCachePath?:(p:string,r:Request)=>boolean;cacheVersionKey?:(e:E)=>string|undefined}
interface HostAdapter{id:string;name:string;adminBasePath?:string;ownsSeo?:boolean;csrfBypassPrefixes?:string[];apiFallback?:H;mediaFallback?:H;fetch?:H;scheduled?:(k:{cron:string;scheduledTime:number},e:E,c:C,runSektorMaintenance:()=>Promise<void>)=>Promise<void>;authBridge?:(r:Request,e:E)=>Promise<HostAuthIdentity|null>;adminPanels?:HostAdminPanel[];mcpActions?:HostMcpAction[];backupTables?:string[];edgeCachePolicy?:HostEdgeCachePolicy;healthChecks?:(e:E)=>Promise<{name:string;ok:boolean;detail:string}[]>}
```

## `apps/sektor/src/server/auth/cf-access.ts`
```ts
verifyCfAccessRequest(req:Request,cfg:{teamDomain:string;aud:string;kv?:CfAccessKvLike}):Promise<{email:string;sub:string;name?:string}|null>
```

## Commands
- `node scripts/host-merge.mjs` (post-`astro build`)
- `node tests/host-contract.test.mjs` (`pnpm run test:host`)

## Caveats
- Host code ONLY in `src/host/**`; React panels in `sectors/custom/admin.ts`.
- `Shell.tsx` reads `/api/host/panels` (never imports `adapter.ts`); iframe `src` must start with `/`.
- Edge cache is opt-in (`shouldCachePath`) when `fetch` is set; call `shouldRunHourlyMaintenance(k.scheduledTime)` in `scheduled`.
- Overwrites: `src/host/public/.sektor-overwrite`.
