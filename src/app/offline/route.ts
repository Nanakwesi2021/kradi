import { cookies, headers } from "next/headers";
import { LOCALES, LOCALE_COOKIE, LOCALE_META, resolveLocale } from "@/i18n/config";
import { dictionaries } from "@/i18n/translate";

/**
 * Offline fallback (Phase 6 §33). The service worker keeps one copy of this
 * document and serves it when a page cannot be loaded. It is deliberately a
 * single self-contained HTML file (inline style and script, no build chunks)
 * so it works offline whatever version of the app is cached, and it holds no
 * data of its own: everything listed is read from this device's IndexedDB,
 * for the user signed in on it. Texts come from the three dictionaries; the
 * script picks the current language from the locale cookie when shown.
 */
const KEYS = ["pageTitle", "pageUnreachable", "pageBody", "pageNothingWaiting", "pageRetry", "waiting", "statusLocalOnly", "statusPendingSync", "statusConflict", "statusFailedFinal"] as const;

export async function GET() {
  const locale = resolveLocale({ cookie: (await cookies()).get(LOCALE_COOKIE)?.value, acceptLanguage: (await headers()).get("accept-language") });
  const strings = Object.fromEntries(
    LOCALES.map((l) => [
      l,
      {
        ...Object.fromEntries(KEYS.map((k) => [k, dictionaries[l].offline[k]])),
        cashSales: dictionaries[l].activity.cashSales,
        title: dictionaries[l].titles.offline,
        dir: LOCALE_META[l].dir,
        money: LOCALE_META[l].money,
      },
    ]),
  );
  const t = strings[locale] as unknown as Record<(typeof KEYS)[number] | "title" | "dir", string>;
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  // JSON inside <script>: "<" escaped so no string can close the tag.
  const data = JSON.stringify({ strings, fallback: locale, cookie: LOCALE_COOKIE }).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="${locale}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${esc(t.title)} · KREDI</title>
<style>
:root{--bg:#f3f3ef;--ink:#1b1f1c;--mut:#5b605c;--card:#fff;--line:#e3e3dc;--sync:#2c4a8a;--sync-bg:#e6ecf8;--err:#a3321f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",sans-serif}
main{max-width:480px;margin:0 auto;min-height:100dvh;display:flex;flex-direction:column;padding:56px 16px 16px;gap:16px}
.ic{width:80px;height:80px;border-radius:50%;background:var(--sync-bg);color:var(--sync);display:grid;place-items:center;margin:0 auto}
h1{font-size:24px;margin:0;text-align:center}p{margin:0;color:var(--mut);text-align:center}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.04em;color:var(--mut);margin:8px 0 0}
ul{list-style:none;margin:0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:14px}
li{display:flex;gap:12px;align-items:center;padding:12px 16px;border-top:1px solid var(--line)}li:first-child{border-top:0}
.g{flex:1;min-width:0}.n{font-weight:600}.s{font-size:13px;color:var(--sync)}.s.e{color:var(--err)}.r{font-family:ui-monospace,monospace;font-size:12px;color:var(--mut)}
.a{font-weight:600;white-space:nowrap;unicode-bidi:isolate;direction:ltr}
button{margin-top:auto;min-height:52px;border:0;border-radius:14px;background:var(--ink);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid var(--sync);outline-offset:2px}
</style>
</head>
<body>
<main id="main">
<div class="ic" aria-hidden="true"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 8.8a15 15 0 0 1 4.2-2.6M10 5.1a15 15 0 0 1 12 3.7M5 12.9a10 10 0 0 1 5.2-2.7M14.8 10.6A10 10 0 0 1 19 12.9M8.5 16.4a5 5 0 0 1 7 0M12 20h.01M2 2l20 20"/></svg></div>
<div role="status" aria-live="polite"><h1 id="h">${esc(t.pageTitle)}</h1></div>
<p id="b">${esc(t.pageBody)}</p>
<section id="list" hidden><h2 id="w"></h2><ul id="ops"></ul></section>
<p id="none" hidden></p>
<button id="retry" type="button">${esc(t.pageRetry)}</button>
</main>
<script>
(function(){
  var D=${data};
  var m=new RegExp("(?:^|; )"+D.cookie+"=([a-z]{2})").exec(document.cookie);
  var loc=m&&D.strings[m[1]]?m[1]:D.fallback, T=D.strings[loc];
  document.documentElement.lang=loc;document.documentElement.dir=T.dir;document.title=T.title+" · KREDI";
  var $=function(id){return document.getElementById(id)};
  var head=function(){$("h").textContent=navigator.onLine?T.pageUnreachable:T.pageTitle};
  head();$("b").textContent=T.pageBody;$("retry").textContent=T.pageRetry;
  window.addEventListener("online",head);window.addEventListener("offline",head);
  $("retry").onclick=function(){location.reload()};
  function money(minor){var v=(Math.abs(minor)/100).toFixed(2).split(".");return v[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g,T.money.group)+T.money.decimal+v[1]+" "+T.money.currency}
  function status(o){if(o.state==="conflict")return[T.statusConflict,1];if(o.state==="failed")return[T.statusFailedFinal,1];return[o.state==="syncing"||o.attempts+o.networkAttempts>0?T.statusPendingSync:T.statusLocalOnly,0]}
  var req;try{req=indexedDB.open("kredi")}catch(e){return}
  req.onupgradeneeded=function(){req.transaction.abort()};
  req.onsuccess=function(){
    var db=req.result;if(!db.objectStoreNames.contains("operations")){db.close();return}
    var tx=db.transaction(["device","operations"],"readonly");
    var g=tx.objectStore("device").get("currentOwner");
    g.onsuccess=function(){
      var owner=g.result&&g.result.value;if(!owner){$("none").textContent=T.pageNothingWaiting;$("none").hidden=false;return}
      var q=tx.objectStore("operations").index("owner").getAll(owner);
      q.onsuccess=function(){
        var focus=(/^\\/m\\/pending\\/([0-9a-f-]{36})$/.exec(location.pathname)||[])[1];
        var ops=q.result.filter(function(o){return o.state!=="synced"&&o.state!=="cancelled"}).sort(function(a,b){return a.operationId===focus?-1:b.operationId===focus?1:b.seq-a.seq});
        if(!ops.length){$("none").textContent=T.pageNothingWaiting;$("none").hidden=false;return}
        $("w").textContent=T.waiting+" · "+ops.length;$("list").hidden=false;
        ops.forEach(function(o){
          var li=document.createElement("li"),g=document.createElement("div");g.className="g";
          var n=document.createElement("div");n.className="n";n.textContent=o.kind==="createCustomer"?String(o.body.name||""):(o.display&&o.display.customerName)||T.cashSales;
          var st=status(o),s=document.createElement("div");s.className="s"+(st[1]?" e":"");s.textContent=st[0];
          var r=document.createElement("div");r.className="r";r.textContent=o.displayId;
          g.appendChild(n);g.appendChild(s);g.appendChild(r);li.appendChild(g);
          if(typeof o.body.amountMinor==="number"){var a=document.createElement("div");a.className="a";a.textContent=(o.kind==="payment"?"-":o.kind==="credit"?"+":"")+money(o.body.amountMinor);li.appendChild(a)}
          $("ops").appendChild(li);
        });
      };
    };
    tx.oncomplete=function(){db.close()};
  };
})();
</script>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
