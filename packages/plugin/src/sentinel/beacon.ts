/**
 * Edge Sentinel + Bandit client beacon: a standalone, dependency-free IIFE (asserted
 * <= 1,024 bytes gzipped in tests and `sektor doctor`). It reports:
 *  - window `error` / `unhandledrejection` and Astro `astro:hydration-error` (with the
 *    nearest `[data-section]` id + type),
 *  - poor Core Web Vitals only (LCP > 4s, CLS > 0.25, INP > 500ms) on page hide,
 *  - bandit impressions for `[data-sektor-exp]`, conversions on `[data-sektor-cta]`
 *    clicks and 75% scroll depth,
 * flushing via `navigator.sendBeacon("/_sektor/telemetry")` on idle / page hide.
 * Payload keys: r=route, s=[{k,m,v,i=sectionId,y=sectionType,t=stack}], b=[{x,a,e}].
 * No cookies are read and no identifiers are sent: the server buckets visitors itself.
 */

export const TELEMETRY_PATH = "/_sektor/telemetry";

/** Single-letter client codes keep the beacon tiny; the server maps them to full kinds. */
export const BEACON_KIND_CODES = { j: "js_error", u: "unhandled_rejection", h: "hydration_error", l: "lcp", c: "cls", n: "inp" } as const;

export const SEKTOR_BEACON_SOURCE = [
	`(()=>{var d=document,w=window,n=navigator,q=[],b=[],t=0,X=[],S=0,L=0,C=0,I=0,u,U="${TELEMETRY_PATH}",`,
	`A=(o,e,f,x)=>o.addEventListener(e,f,x),`,
	`g=e=>{e=e&&e.closest?e.closest("[data-section]"):0;return e?[e.id,e.dataset.section]:[]},`,
	`T=(x,l)=>x?(x+"").slice(0,l):u,`,
	`p=(k,m,v,e,s)=>{var z=g(e);q.length<20&&q.push({k:k,m:T(m,300),v:v,i:z[0],y:z[1],t:T(s,500)});f()},`,
	`F=()=>{t=0;q.length+b.length&&n.sendBeacon(U,JSON.stringify({r:location.pathname,s:q.length?q.splice(0):u,b:b.length?b.splice(0):u}))},`,
	`f=()=>{t||(t=setTimeout(()=>(w.requestIdleCallback||setTimeout)(F),3e3))},`,
	`B=e=>{X.forEach(v=>b.push({x:v[0],a:v[1],e:e}));f()},`,
	`P=(y,c)=>{try{new PerformanceObserver(l=>l.getEntries().forEach(c)).observe({type:y,buffered:!0})}catch(x){}};`,
	`A(w,"error",e=>p(/hydrat/i.test(e.message)?"h":"j",e.message,u,e.target,e.error&&e.error.stack));`,
	`A(w,"unhandledrejection",e=>{var r=e.reason;p("u",r&&r.message||r,u,0,r&&r.stack)});`,
	`A(d,"astro:hydration-error",e=>{var r=e.detail&&e.detail.error;p("h",r&&r.message||"hydration failed",u,e.target,r&&r.stack)});`,
	`P("largest-contentful-paint",e=>L=e.startTime);P("layout-shift",e=>{e.hadRecentInput||(C+=e.value)});P("event",e=>{e.duration>I&&(I=e.duration)});`,
	`d.querySelectorAll("[data-sektor-exp]").forEach(e=>X.push([e.dataset.sektorExp,e.dataset.sektorVariant]));X.length&&B("i");`,
	`A(d,"click",e=>{e.target.closest&&e.target.closest("[data-sektor-cta]")&&B("c")},!0);`,
	`A(w,"scroll",()=>{!S&&w.scrollY+w.innerHeight>=.75*d.documentElement.scrollHeight&&(S=1,B("s"))},{passive:!0});`,
	`A(d,"visibilitychange",()=>{if(d.visibilityState=="hidden"){L>4e3&&p("l",0,Math.round(L));C>.25&&p("c",0,Math.round(C*1e3)/1e3);I>500&&p("n",0,Math.round(I));L=C=I=0;F()}})})()`,
].join("");
