# Shared building blocks for the KREDI Morocco canvas generator.
import json, random

FONT_LINK = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&amp;family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&amp;family=IBM+Plex+Mono:wght@400;500&amp;display=swap">'

CSS = r"""
body{margin:0;background:#E7E8E3}
*{box-sizing:border-box}
a{color:#15201B}a:hover{color:#000}
.ph,.pg{--bg:#F3F3EF;--surface:#FFFFFF;--sunken:#EBEBE5;--ink:#15201B;--ink2:#4C5751;--ink3:#646C67;--line:#DDDED7;--line2:#BFC2B9;--credit:#A6450C;--credit-soft:#FBEADB;--credit-ink:#7A3109;--pay:#0E6B4A;--pay-soft:#DFF0E7;--pay-ink:#0A5038;--warn:#875800;--warn-soft:#FFF1CC;--warn-ink:#6B4500;--err:#B42318;--err-soft:#FCE9E7;--err-ink:#8E1B12;--sync:#2350A6;--sync-soft:#E6EDFA;--sync-ink:#1B3F85;color:var(--ink);font-family:'IBM Plex Sans','IBM Plex Sans Arabic',system-ui,sans-serif;font-size:16px;line-height:1.45}
.ph{width:390px;height:844px;background:var(--bg);display:flex;flex-direction:column;position:relative;overflow:hidden}
.pg{background:var(--bg);padding:64px;display:flex;flex-direction:column;gap:40px}
[dir=rtl]{font-family:'IBM Plex Sans Arabic','IBM Plex Sans',system-ui,sans-serif}
[dir=rtl] .dirflip{transform:scaleX(-1)}
.num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
.top{display:flex;align-items:center;gap:4px;padding:12px 8px 4px;min-height:64px}
.top h1{font-size:20px;font-weight:600;margin:0;flex:1;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ib{width:44px;height:44px;display:inline-flex;align-items:center;justify-content:center;border-radius:10px;color:var(--ink);background:transparent;border:0;text-decoration:none;flex:none;font-family:inherit}
.ib.box{background:var(--surface);border:1px solid var(--line)}
.scroll{flex:1;overflow:hidden;padding:0 16px 16px;display:flex;flex-direction:column;gap:16px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:12px}
.pad{padding:16px}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:56px;border-radius:10px;font-size:17px;font-weight:600;text-decoration:none;border:0;width:100%;font-family:inherit;padding:0 16px;cursor:pointer}
.btn.sm{min-height:48px;font-size:16px}
.b-ink{background:var(--ink);color:#fff}a.b-ink:hover{color:#fff}
.b-credit{background:var(--credit);color:#fff}a.b-credit:hover{color:#fff}
.b-pay{background:var(--pay);color:#fff}a.b-pay:hover{color:#fff}
.b-ghost{background:var(--surface);color:var(--ink);border:1.5px solid var(--line2)}
.b-danger{background:var(--surface);color:var(--err);border:1.5px solid var(--err)}
.b-text{background:transparent;color:var(--ink);min-height:48px;text-decoration:underline;text-underline-offset:3px;font-weight:500}
.b-dis{background:var(--sunken);color:#8A918C}
.row{display:flex;align-items:center;gap:12px;padding:12px 16px;min-height:64px;border-bottom:1px solid var(--line);text-decoration:none;color:inherit;background:var(--surface)}
.row:last-child{border-bottom:0}
.av{width:40px;height:40px;border-radius:50%;background:var(--sunken);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:15px;color:var(--ink2);flex:none}
.av.lg{width:56px;height:56px;font-size:20px}
.grow{flex:1;min-width:0}
.end{text-align:end}
.t1{font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t2{font-size:14px;color:var(--ink2)}
.cap{font-size:13px;color:var(--ink3)}
.h1{font-size:26px;font-weight:600;line-height:1.25;margin:0}
.h2{font-size:20px;font-weight:600;line-height:1.3;margin:0}
.p{font-size:16px;color:var(--ink2);margin:0}
.badge{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border-radius:6px;font-size:13px;font-weight:600;white-space:nowrap}
.bg-credit{background:var(--credit-soft);color:var(--credit-ink)}
.bg-pay{background:var(--pay-soft);color:var(--pay-ink)}
.bg-warn{background:var(--warn-soft);color:var(--warn-ink)}
.bg-err{background:var(--err-soft);color:var(--err-ink)}
.bg-sync{background:var(--sync-soft);color:var(--sync-ink)}
.bg-neutral{background:var(--sunken);color:var(--ink2)}
.c-credit{color:var(--credit)}.c-pay{color:var(--pay)}.c-err{color:var(--err)}.c-sync{color:var(--sync)}.c-warn{color:var(--warn)}
.nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));align-items:end;background:var(--surface);border-top:1px solid var(--line);padding:6px 4px 24px;flex:none}
.nav a{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:12px;min-height:52px;color:var(--ink3);text-decoration:none;font-weight:500}
.nav a.on{color:var(--ink);font-weight:600}
.nav .f{width:58px;height:58px;border-radius:16px;background:var(--ink);color:#fff;display:flex;align-items:center;justify-content:center;margin-top:-26px;box-shadow:0 2px 8px rgba(21,32,27,.28)}
.kp{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:8px 16px}
.key{height:60px;border-radius:10px;background:var(--surface);border:1px solid var(--line);font-size:26px;font-weight:500;display:flex;align-items:center;justify-content:center;font-family:inherit;color:var(--ink);padding:0}
.key.fn{background:var(--sunken);font-size:22px}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 14px;border-radius:20px;border:1.5px solid var(--line2);background:var(--surface);font-size:15px;font-weight:500;color:var(--ink);white-space:nowrap;font-family:inherit;text-decoration:none}
.chip.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.scrim{position:absolute;inset:0;background:rgba(21,32,27,.5)}
.sheet{position:absolute;left:0;right:0;bottom:0;background:var(--surface);border-radius:16px 16px 0 0;padding:8px 16px 28px;display:flex;flex-direction:column;gap:16px;box-shadow:0 -4px 24px rgba(0,0,0,.14)}
.grab{width:40px;height:4px;border-radius:2px;background:var(--line2);align-self:center}
.banner{display:flex;gap:10px;align-items:flex-start;padding:10px 16px;font-size:14px;font-weight:500;line-height:1.4;flex:none}
.kv{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font-size:16px}
.kv:last-child{border-bottom:0}
.kv .k{color:var(--ink2)}
.lbl{font-size:15px;font-weight:600;margin:0 0 6px;display:block}
.field{min-height:56px;border:1.5px solid var(--line2);border-radius:10px;background:var(--surface);display:flex;align-items:center;padding:0 14px;font-size:17px;gap:8px}
.field.err{border-color:var(--err);border-width:2px}
.field.focus{border-color:var(--ink);box-shadow:0 0 0 3px rgba(35,80,166,.35)}
.field input{border:0;outline:0;font:inherit;flex:1;background:transparent;min-width:0;color:var(--ink);padding:0}
.bar{height:8px;border-radius:4px;background:var(--sunken);overflow:hidden;display:flex}
.bar span{display:block;height:100%}
.sec{font-size:13px;font-weight:600;color:var(--ink3);letter-spacing:.02em;margin:0}
.day{padding:14px 16px 6px;font-size:13px;font-weight:600;color:var(--ink3);display:flex;justify-content:space-between}
.amtbig{font-size:44px;font-weight:600;letter-spacing:-.01em;line-height:1.1}
.amtmid{font-size:32px;font-weight:600;line-height:1.15}
.dec{font-size:.6em;font-weight:500;color:var(--ink2)}
.list{background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.ic-c{width:40px;height:40px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:none}
.foot{padding:12px 16px 28px;display:flex;flex-direction:column;gap:8px;flex:none;background:var(--bg)}
.foot2{display:flex;gap:8px}
.seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));background:var(--sunken);border-radius:10px;padding:4px;gap:4px}
.seg a{min-height:40px;display:flex;align-items:center;justify-content:center;border-radius:8px;font-size:15px;font-weight:500;color:var(--ink2);text-decoration:none}
.seg a.on{background:var(--surface);color:var(--ink);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.toggle{width:52px;height:32px;border-radius:16px;background:var(--line2);position:relative;flex:none}
.toggle.on{background:var(--pay)}
.toggle i{position:absolute;top:3px;width:26px;height:26px;border-radius:50%;background:#fff;inset-inline-start:3px}
.toggle.on i{inset-inline-start:23px}
.radio{width:24px;height:24px;border-radius:50%;border:2px solid var(--line2);flex:none;display:flex;align-items:center;justify-content:center}
.radio.on{border-color:var(--ink)}
.radio.on i{width:12px;height:12px;border-radius:50%;background:var(--ink)}
.opt{display:flex;align-items:center;gap:12px;padding:14px 16px;border:1.5px solid var(--line2);border-radius:12px;background:var(--surface);text-decoration:none;color:inherit;min-height:60px}
.opt.on{border:2px solid var(--ink)}
.skel{background:#E2E3DC;border-radius:6px}
.otp{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.otp span{height:60px;border:1.5px solid var(--line2);border-radius:10px;background:var(--surface);display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:600}
.otp span.cur{border:2px solid var(--ink)}
.ds-h{font-size:40px;font-weight:600;margin:0;letter-spacing:-.01em}
.ds-s{font-size:22px;font-weight:600;margin:0}
.ds-grid{display:grid;gap:24px}
.sw{border-radius:12px;border:1px solid var(--line);overflow:hidden;background:var(--surface)}
.sw div.c{height:72px}
.sw div.m{padding:10px 12px;font-size:13px;line-height:1.4}
.mono{font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:13px}
.wf{background:#fff;border:1.5px solid #9AA09A;border-radius:14px;height:600px;padding:12px;display:flex;flex-direction:column;gap:8px}
.wf div{background:#E4E6E1;border-radius:6px;font-size:12px;color:#4C5751;display:flex;align-items:center;padding:0 8px}
.wf .o{background:transparent;border:1.5px dashed #9AA09A}
.wf .d{background:#3B4540;color:#fff}
.box{background:var(--surface);border:1.5px solid var(--line2);border-radius:10px;padding:10px 14px;font-size:15px;font-weight:500}
"""

ICONS = {
 'plus':'M12 5v14M5 12h14','minus':'M5 12h14',
 'up':'M7 17 17 7M8 7h9v9','down':'M17 7 7 17M16 17H7V8',
 'search':'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM20 20l-4-4',
 'qr':'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2v2M18 18h2v2h-2',
 'userplus':'M15 19c0-2.8-2.7-5-6-5s-6 2.2-6 5M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM19 8v6M16 11h6',
 'back':'M19 12H5M12 19l-7-7 7-7','chev':'M9 6l6 6-6 6','chevd':'M6 9l6 6 6-6',
 'home':'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
 'book':'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12M9 8h6',
 'activity':'M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1',
 'more':'M4 7h16M4 12h16M4 17h16',
 'wifioff':'M3 3l18 18M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.8M19 12.9a10 10 0 0 0-2.3-1.7M2 9.3a15 15 0 0 1 4.2-2.6M22 9.3A15 15 0 0 0 11 5.1M12 20h.01',
 'cloud':'M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18zM9.5 13.5l2 2 3.5-3.5',
 'refresh':'M20 11a8 8 0 0 0-14.9-3.5M4 4v4h4M4 13a8 8 0 0 0 14.9 3.5M20 20v-4h-4',
 'check':'M5 12.5l4.5 4.5L19 7.5','alert':'M12 3.5l9.5 17h-19zM12 10v4.5M12 17.5h.01',
 'x':'M6 6l12 12M18 6L6 18',
 'phone':'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
 'msg':'M4 5h16v11H9l-5 4z','bell':'M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 21h4',
 'lock':'M6 11h12v10H6zM8 11V7a4 4 0 1 1 8 0v4',
 'shield':'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
 'clock':'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 2',
 'receipt':'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
 'undo':'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
 'users':'M16 19c0-2.5-2.5-4.5-5.5-4.5S5 16.5 5 19M10.5 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM17 11a3 3 0 0 0 0-6M20 19c0-2-1.2-3.6-3-4.2',
 'sliders':'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h12M20 18h0M15 4v4M9 10v4M18 16v4',
 'chart':'M4 20V10M10 20V4M16 20v-7M3 20h18',
 'store':'M4 9l1.5-5h13L20 9M4 9v11h16V9M4 9h16M9 20v-6h6v6',
 'globe':'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
 'bksp':'M9 5h11v14H9l-6-7zM12 9l6 6M18 9l-6 6',
 'camera':'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 0 0 0-7z',
 'card':'M3 6h18v12H3zM3 10h18M7 15h3','cash':'M3 7h18v10H3zM12 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM6 10v4M18 10v4',
 'help':'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7M12 17h.01',
 'logout':'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10','send':'M4 12l16-8-6 16-3-7z',
 'tag':'M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01','flag':'M5 21V4M5 4h12l-2 4 2 4H5',
 'user':'M18 20c0-3-2.7-5.5-6-5.5S6 17 6 20M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z',
 'contacts':'M5 3h13v18H5zM9 3v18M13 9a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM16 17c0-1.5-1.3-2.5-3-2.5S10 15.5 10 17',
 'share':'M12 4v11M8 8l4-4 4 4M5 14v6h14v-6','download':'M12 4v11M8 11l4 4 4-4M5 20h14',
 'pause':'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM10 9v6M14 9v6',
}
FLIP = {'back','chev','undo','bksp','send','logout'}

def ic(name, size=22, sw=2, cls='', label=None):
    d = ICONS[name]
    c = ('dirflip ' if name in FLIP else '') + cls
    aria = f' role="img" aria-label="{label}"' if label else ' aria-hidden="true"'
    return (f'<svg class="{c.strip()}" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round"{aria}><path d="{d}"></path></svg>')

NB = ' '
def fmt(v, cur='MAD', dec=True):
    neg = v < 0
    v = abs(v)
    ent = int(v); c = round((v - ent) * 100)
    s = f'{ent:,}'.replace(',', NB)
    s = s + (f',{c:02d}' if dec else '')
    if cur: s += ' ' + cur
    return ('−' if neg else '') + s

def amt(v, cur='MAD', cls='', sign=''):
    return f'<bdi class="num {cls}" dir="ltr">{sign}{fmt(v, cur)}</bdi>'

def big(v, cur='MAD', sign='', cls='amtbig'):
    ent = int(abs(v)); c = round((abs(v) - ent) * 100)
    s = f'{ent:,}'.replace(',', NB)
    return f'<bdi class="num {cls}" dir="ltr">{sign}{s}<span class="dec">,{c:02d} {cur}</span></bdi>'

# ---------- common fragments ----------
def top(title, back=None, right='', lang='fr'):
    lb = 'Retour' if lang == 'fr' else 'رجوع'
    b = f'<a class="ib" href="{back}" aria-label="{lb}">{ic("back")}</a>' if back else ''
    pad = '' if back else ' style="padding-inline-start:16px"'
    return f'<header class="top"{pad}>{b}<h1>{title}</h1>{right}</header>'

NAV_FR = [('home','Accueil','M05-Accueil.dc.html'),('book','Carnet','M13-Carnet.dc.html'),('plus','Vente','M06-Vente-montant.dc.html'),('activity','Activité','M19-Activite.dc.html'),('more','Plus','M20-Plus.dc.html')]
NAV_AR = [('home','الرئيسية','A01-AR-Accueil.dc.html'),('book','الكناش','M13-Carnet.dc.html'),('plus','بيع','A02-AR-Vente.dc.html'),('activity','النشاط','M19-Activite.dc.html'),('more','المزيد','M20-Plus.dc.html')]

def nav(active=0, lang='fr'):
    items = NAV_FR if lang == 'fr' else NAV_AR
    out = []
    for i, (icon, label, href) in enumerate(items):
        if i == 2:
            out.append(f'<a href="{href}" aria-label="{label}"><span class="f">{ic("plus", 30, 2.4)}</span><span>{label}</span></a>')
        else:
            on = ' class="on" aria-current="page"' if i == active else ''
            out.append(f'<a href="{href}"{on}>{ic(icon, 24)}<span>{label}</span></a>')
    return '<nav class="nav" aria-label="Navigation principale">' + ''.join(out) + '</nav>'

def badge(kind, text, icon=None):
    i = ic(icon, 14, 2.4) if icon else ''
    return f'<span class="badge bg-{kind}">{i}{text}</span>'

def cust_row(ini, name, sub, v, b='', href='M14-Client.dc.html', cur='MAD'):
    right = f'<div class="end">{amt(v, cur, "t1")}<div style="margin-top:2px">{b}</div></div>' if v is not None else b
    return (f'<a class="row" href="{href}"><span class="av" aria-hidden="true">{ini}</span>'
            f'<div class="grow"><div class="t1">{name}</div><div class="cap">{sub}</div></div>{right}</a>')

TX = {
 'credit': ('credit', 'up', '+'),
 'pay': ('pay', 'down', '−'),
 'rev': ('neutral', 'undo', '−'),
 'adj': ('warn', 'sliders', '+'),
}
def tx_row(kind, title, sub, v, after=None, extra='', href=None, cur='MAD', after_lbl='Solde'):
    k, icon, sign = TX[kind]
    col = {'credit':'c-credit','pay':'c-pay','rev':'','adj':'c-warn'}[kind]
    a = f'<div class="cap">{after_lbl} <bdi class="num" dir="ltr">{fmt(after, cur)}</bdi></div>' if after is not None else ''
    tag = 'a' if href else 'div'
    h = f' href="{href}"' if href else ''
    strike = ' style="text-decoration:line-through;color:var(--ink3)"' if 'struck' in extra else ''
    ex = extra.replace('struck', '')
    return (f'<{tag} class="row"{h}><span class="ic-c bg-{k}">{ic(icon, 20, 2.2)}</span>'
            f'<div class="grow"><div class="t1"{strike}>{title}</div><div class="cap">{sub}</div>{ex}</div>'
            f'<div class="end"><bdi class="num t1 {col}" dir="ltr"{strike}>{sign}{fmt(v, cur)}</bdi>{a}</div></{tag}>')

def keypad(lang='fr'):
    keys = ['1','2','3',('bksp',),'4','5','6','+','7','8','9','C',',','0','00','=']
    out = []
    for k in keys:
        if isinstance(k, tuple):
            out.append(f'<button class="key fn" aria-label="{"Effacer" if lang=="fr" else "مسح"}">{ic("bksp", 26)}</button>')
        elif k in '+C=':
            lab = {'+':'Ajouter','C':'Tout effacer','=':'Total'}[k]
            out.append(f'<button class="key fn" aria-label="{lab}">{k}</button>')
        else:
            out.append(f'<button class="key num">{k}</button>')
    return '<div class="kp" dir="ltr">' + ''.join(out) + '</div>'

def limit_bar(bal, lim, lang='fr'):
    pct = min(100, round(bal / lim * 100))
    col = 'var(--credit)' if pct < 80 else 'var(--warn)' if pct <= 100 else 'var(--err)'
    rem = lim - bal
    if lang == 'fr':
        lbl = f'Limite {fmt(lim)}'; dis = f'Disponible <bdi class="num" dir="ltr">{fmt(max(rem,0))}</bdi>'
    else:
        lbl = f'الحد <bdi class="num" dir="ltr">{fmt(lim, "درهم")}</bdi>'; dis = f'باقي ليه <bdi class="num" dir="ltr">{fmt(max(rem,0), "درهم")}</bdi>'
    return (f'<div style="display:flex;flex-direction:column;gap:6px"><div class="bar" role="img" aria-label="{pct}% de la limite utilisée"><span style="width:{pct}%;background:{col}"></span></div>'
            f'<div style="display:flex;justify-content:space-between" class="cap"><span>{dis}</span><span>{lbl}</span></div></div>')

def offline_banner(lang='fr', href='M25-Synchro.dc.html'):
    t = ('Hors ligne. Vos opérations sont enregistrées et partiront au retour du réseau.' if lang == 'fr'
         else 'ما كاينش الريزو. العمليات محفوظة وغادي يتسيفطو ملي يرجع.')
    return (f'<a class="banner" href="{href}" style="background:var(--sync-soft);color:var(--sync-ink);text-decoration:none" role="status">'
            f'{ic("wifioff", 20)}<span class="grow">{t}</span>{ic("chev", 18)}</a>')

def qr_svg(size=220, seed=7):
    random.seed(seed)
    n = 25; cell = size / n
    rects = []
    def finder(x, y):
        for i in range(7):
            for j in range(7):
                if i in (0, 6) or j in (0, 6) or (2 <= i <= 4 and 2 <= j <= 4):
                    rects.append((x + i, y + j))
    finder(0, 0); finder(n - 7, 0); finder(0, n - 7)
    for i in range(n):
        for j in range(n):
            if (i < 8 and j < 8) or (i >= n - 8 and j < 8) or (i < 8 and j >= n - 8):
                continue
            if random.random() < 0.47:
                rects.append((i, j))
    body = ''.join(f'<rect x="{x*cell:.1f}" y="{y*cell:.1f}" width="{cell+0.3:.1f}" height="{cell+0.3:.1f}"></rect>' for x, y in rects)
    return f'<svg width="{size}" height="{size}" viewBox="0 0 {size} {size}" fill="#15201B" role="img" aria-label="Code QR"><rect width="{size}" height="{size}" fill="#fff"></rect>{body}</svg>'

def page(title, body, w=390, h=844, lang='fr', rtl=False, root_cls='ph', extra_css=''):
    d = ' dir="rtl"' if rtl else ''
    props = json.dumps({"$preview": {"width": w, "height": h}})
    style = '' if root_cls == 'ph' else f' style="width:{w}px;min-height:{h}px"'
    return f'''<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
{FONT_LINK}
<style>{CSS}{extra_css}</style>
</helmet>
<div class="{root_cls}"{d}{style}>
{body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{props}'>
class Component extends DCLogic {{
renderVals() {{
return {{}};
}}
}}
</script>
</body>
</html>
'''
