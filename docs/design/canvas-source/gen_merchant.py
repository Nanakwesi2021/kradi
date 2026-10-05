from gen_lib import *

S = {}  # filename -> (title, body, kwargs)

def add(name, title, body, **kw):
    S[name] = (title, body, kw)

# ---------------- Onboarding ----------------
add('M01-Bienvenue.dc.html', 'Bienvenue', f'''
<div style="flex:1;display:flex;flex-direction:column;padding:72px 24px 0;gap:28px">
  <div style="display:flex;align-items:center;gap:10px">
    <span style="width:44px;height:44px;border-radius:10px;background:var(--ink);color:#fff;display:flex;align-items:center;justify-content:center">{ic("book", 24)}</span>
    <span style="font-size:22px;font-weight:700;letter-spacing:.02em">KREDI</span>
  </div>
  <h1 class="h1" style="font-size:32px">Votre carnet de crédit, sur votre téléphone.</h1>
  <p class="p" style="font-size:17px">Notez qui vous doit, combien, et encaissez plus vite. Comme le carnet, sans les pages perdues.</p>
  <div class="list">
    <div class="row">{ic("check",20,2.4,"c-pay")}<span class="t2" style="color:var(--ink)">Gratuit pour commencer</span></div>
    <div class="row">{ic("wifioff",20,2,"c-sync")}<span class="t2" style="color:var(--ink)">Fonctionne sans internet</span></div>
    <div class="row">{ic("msg",20,2,"")}<span class="t2" style="color:var(--ink)">Vos clients reçoivent leur solde par SMS</span></div>
  </div>
</div>
<div class="foot">
  <p class="sec" style="text-align:center">Choisissez votre langue · اختار اللغة</p>
  <div class="foot2">
    <a class="btn b-ink" href="M02-Telephone.dc.html">Français</a>
    <a class="btn b-ghost" href="M02-Telephone.dc.html" lang="ar" style="font-family:'IBM Plex Sans Arabic'">العربية</a>
  </div>
</div>''')

add('M02-Telephone.dc.html', 'Numéro de téléphone', f'''
{top("", "M01-Bienvenue.dc.html")}
<div class="scroll" style="padding-top:8px;gap:24px">
  <div style="display:flex;flex-direction:column;gap:8px"><p class="cap">Étape 1 sur 3</p><h1 class="h1">Votre numéro de téléphone</h1>
  <p class="p">Nous vous envoyons un code par SMS. Pas de mot de passe à retenir.</p></div>
  <div><label class="lbl" for="tel">Numéro mobile</label>
  <div class="field focus" dir="ltr"><span class="num" style="color:var(--ink2);font-weight:500">+212</span><span style="width:1px;height:28px;background:var(--line2)"></span><input id="tel" class="num" inputmode="tel" value="6 61 23 45 67"></div>
  <p class="cap" style="margin:6px 0 0">Exemple : 6 12 34 56 78</p></div>
</div>
<div class="foot"><a class="btn b-ink" href="M03-Code.dc.html">Recevoir le code</a>
<p class="cap" style="text-align:center;margin:0">En continuant, vous acceptez les <a href="#">conditions</a> et la <a href="#">politique de confidentialité</a>.</p></div>
<div style="height:300px;background:#D4D6D0;flex:none;display:flex;align-items:center;justify-content:center" class="cap" aria-hidden="true">Clavier numérique du téléphone</div>''')

add('M03-Code.dc.html', 'Code SMS', f'''
{top("", "M02-Telephone.dc.html")}
<div class="scroll" style="padding-top:8px;gap:24px">
  <div style="display:flex;flex-direction:column;gap:8px"><p class="cap">Étape 2 sur 3</p><h1 class="h1">Entrez le code reçu</h1>
  <p class="p">Envoyé au <bdi class="num" dir="ltr">+212 6 61 23 45 67</bdi>. <a href="M02-Telephone.dc.html">Modifier</a></p></div>
  <div class="otp num" dir="ltr" role="group" aria-label="Code à 6 chiffres"><span>4</span><span>8</span><span>2</span><span class="cur"></span><span></span><span></span></div>
  <p class="t2" style="margin:0">Le code se remplit tout seul s'il arrive sur ce téléphone.</p>
  <p class="cap" style="margin:0">{ic("clock",16)} Renvoyer le code dans <bdi class="num">0:42</bdi></p>
</div>
<div class="foot"><a class="btn b-ink" href="M04-Boutique.dc.html">Continuer</a></div>
<div style="height:300px;background:#D4D6D0;flex:none;display:flex;align-items:center;justify-content:center" class="cap" aria-hidden="true">Clavier numérique du téléphone</div>''')

add('M04-Boutique.dc.html', 'Votre boutique', f'''
{top("", "M03-Code.dc.html")}
<div class="scroll" style="padding-top:8px;gap:20px">
  <div style="display:flex;flex-direction:column;gap:8px"><p class="cap">Étape 3 sur 3</p><h1 class="h1">Votre boutique</h1></div>
  <div><label class="lbl" for="sn">Nom de la boutique</label><div class="field focus"><input id="sn" value="Hanout Al Baraka"></div></div>
  <div><label class="lbl" for="sq">Quartier <span class="cap" style="font-weight:400">(optionnel)</span></label><div class="field"><input id="sq" value="Hay Mohammadi, Casablanca"></div></div>
  <div><p class="lbl">Limite de crédit par défaut</p><p class="cap" style="margin:-2px 0 10px">Vous pourrez la changer pour chaque client.</p>
  <div class="chips"><span class="chip">200</span><span class="chip on">{ic("check",16,2.6)}500</span><span class="chip">1 000</span><span class="chip">Sans limite</span></div></div>
  <div class="card pad" style="display:flex;gap:12px;align-items:center"><div class="grow"><div class="t1">Prévenir mes clients par SMS</div><div class="cap">À chaque crédit et paiement</div></div><span class="toggle on" role="switch" aria-checked="true" aria-label="SMS aux clients"><i></i></span></div>
</div>
<div class="foot"><a class="btn b-ink" href="S01-Carnet-vide.dc.html">Ouvrir mon carnet</a></div>''')

# ---------------- Home ----------------
HOME_ATTN = (cust_row('MT','Mustapha Tazi','Pas de paiement depuis 32 jours',620,badge('err','En retard','clock'))
           + cust_row('NB','Naima Berrada','472 sur 500 utilisés',472,badge('warn','Proche limite','alert'))
           + cust_row('YA','Youssef Amrani','Relancé il y a 5 jours',310,badge('neutral','Relancé','send')))

def home_body(offline=False):
    sync = (f'<a class="ib" href="M25-Synchro.dc.html" aria-label="3 opérations en attente"><span class="c-sync">{ic("clock",22)}</span></a>' if offline
            else f'<a class="ib" href="M25-Synchro.dc.html" aria-label="Tout est synchronisé"><span class="c-pay">{ic("cloud",24)}</span></a>')
    ban = offline_banner() if offline else ''
    recent = (tx_row('credit','Hassan Benali','Il y a 4 min · Ahmed',28, href='M14-Client.dc.html',
                     extra=(f'<div style="margin-top:4px">{badge("sync","En attente","clock")}</div>' if offline else ''))
            + tx_row('pay','Fatima Zahra El Idrissi','Il y a 25 min · Ahmed',100, href='M14-Client.dc.html')
            + tx_row('credit','Rachid Alaoui','10:12 · Karim',46.5, href='M14-Client.dc.html'))
    return f'''
{ban}
<header class="top" style="padding-inline-start:16px"><div class="grow"><div class="cap">Bonjour Ahmed</div><h1 style="padding:0;font-size:20px">Hanout Al Baraka</h1></div>{sync}<a class="ib" href="S06-Notifications.dc.html" aria-label="Notifications, 2 nouvelles">{ic("bell",24)}</a></header>
<div class="scroll" style="gap:14px">
  <a class="card pad" href="M13-Carnet.dc.html" style="text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:6px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="t2" style="font-weight:600;color:var(--ink)">On vous doit</span><span class="cap" style="display:flex;align-items:center;gap:2px">18 clients {ic("chev",16)}</span></div>
    {big(4850)}
  </a>
  <div class="card" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr))">
    <div style="padding:12px 14px;border-inline-end:1px solid var(--line)"><div class="cap">Ventes du jour</div><div class="t1 num" dir="ltr" style="text-align:start">2 450,00</div></div>
    <div style="padding:12px 14px;border-inline-end:1px solid var(--line)"><div class="cap">Crédit donné</div><div class="t1 num c-credit">+200,00</div></div>
    <div style="padding:12px 14px"><div class="cap">Encaissé</div><div class="t1 num c-pay">400,00</div></div>
  </div>
  <div class="foot2">
    <a class="btn b-credit" href="M06-Vente-montant.dc.html">{ic("up",22,2.4)}Crédit</a>
    <a class="btn b-pay" href="M07-Choisir-client.dc.html">{ic("down",22,2.4)}Paiement</a>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">À suivre</h2><a class="cap" href="M13-Carnet.dc.html">Tout voir</a></div>
  <div class="list">{HOME_ATTN}</div>
  <h2 class="sec">Dernières opérations</h2>
  <div class="list">{recent}</div>
</div>
{nav(0)}'''

add('M05-Accueil.dc.html', 'Accueil marchand', home_body())

# ---------------- New sale ----------------
add('M06-Vente-montant.dc.html', 'Nouvelle vente · montant', f'''
{top("Nouvelle vente", "M05-Accueil.dc.html")}
<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:0 16px">
  <p class="cap num" dir="ltr" style="margin:0">12,00 + 8,50 + 7,50</p>
  <div role="status" aria-live="polite" aria-label="Montant : 28,00 MAD">{big(28, cls="amtbig")}</div>
  <a class="chip" href="#notes" style="margin-top:12px">{ic("tag",18)}Ajouter une note ou des articles</a>
  <div class="chips" style="justify-content:center;margin-top:4px"><span class="chip">Pain</span><span class="chip">Lait</span><span class="chip">Sucre</span><span class="chip">Huile</span><span class="chip">Thé</span></div>
</div>
{keypad()}
<div class="foot" style="padding-top:8px"><div class="foot2">
  <a class="btn b-ghost" href="M09b-Succes-comptant.dc.html" style="flex:1">{ic("cash",22)}Comptant</a>
  <a class="btn b-credit" href="M07-Choisir-client.dc.html" style="flex:1.4">À crédit {ic("chev",20,2.4)}</a>
</div></div>''')

PICK_ROWS = (cust_row('HB','Hassan Benali','Doit 120,00 · limite 500',None,f'<span class="cap">{ic("chev",18)}</span>',href='M08-Confirmer-credit.dc.html')
  + cust_row('FZ','Fatima Zahra El Idrissi','Doit 85,00 · limite 1 000',None,f'<span class="cap">{ic("chev",18)}</span>',href='M08-Confirmer-credit.dc.html')
  + cust_row('NB','Naima Berrada','Doit 472,00 · limite 500',None,badge('warn','Proche limite','alert'),href='M10-Limite-depassee.dc.html')
  + cust_row('RA','Rachid Alaoui','Doit 46,50 · sans limite',None,f'<span class="cap">{ic("chev",18)}</span>',href='M08-Confirmer-credit.dc.html'))

def picker_body():
    return f'''
{top("Crédit de 28,00 MAD · pour qui ?", "M06-Vente-montant.dc.html")}
<div class="scroll" style="gap:12px">
  <div class="field focus">{ic("search",22)}<input aria-label="Rechercher un client" placeholder="Nom ou numéro de téléphone"></div>
  <div class="foot2">
    <a class="btn b-ghost sm" href="M28-Scanner.dc.html">{ic("qr",20)}Scanner QR</a>
    <a class="btn b-ghost sm" href="M11-Nouveau-client.dc.html">{ic("userplus",20)}Nouveau client</a>
  </div>
  <h2 class="sec">Clients récents</h2>
  <div class="list">{PICK_ROWS}</div>
  <h2 class="sec">Tous les clients · 64</h2>
  <div class="list">{cust_row('AB','Amina Bennani','Doit 0,00',None,'',href='M08-Confirmer-credit.dc.html')}</div>
</div>'''

add('M07-Choisir-client.dc.html', 'Choisir le client', picker_body())

CONFIRM_SHEET = f'''
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="cft">
  <div class="grab"></div>
  <div style="display:flex;align-items:center;gap:12px"><span class="av lg">HB</span><div class="grow"><h2 class="h2" id="cft">Hassan Benali</h2><div class="cap num" dir="ltr" style="text-align:start">06 61 98 22 14</div></div>{badge("credit","Achat à crédit","up")}</div>
  <div style="text-align:center;padding:4px 0">{big(28, sign="+", cls="amtbig c-credit")}<p class="cap" style="margin:4px 0 0">Pain, lait, sucre</p></div>
  <div>
    <div class="kv"><span class="k">Solde actuel</span>{amt(120, cls="t1")}</div>
    <div class="kv"><span class="k">Ce crédit</span>{amt(28, cls="t1 c-credit", sign="+")}</div>
    <div class="kv" style="border-bottom:0"><span style="font-weight:600">Nouveau solde</span>{amt(148, cls="h2")}</div>
  </div>
  {limit_bar(148, 500)}
  <div style="display:flex;align-items:center;gap:12px"><span class="grow t2">Envoyer un SMS à Hassan</span><span class="toggle on" role="switch" aria-checked="true" aria-label="Envoyer un SMS"><i></i></span></div>
  <a class="btn b-credit" href="M09-Succes-credit.dc.html">Confirmer le crédit · <bdi class="num" dir="ltr">28,00 MAD</bdi></a>
  <a class="btn b-text" href="M06-Vente-montant.dc.html">Modifier le montant</a>
</section>'''
add('M08-Confirmer-credit.dc.html', 'Confirmer le crédit', picker_body() + CONFIRM_SHEET)

def success(kind, title, name, v, before, after, meta, primary_href, second, second_href, pending=False):
    col = 'credit' if kind == 'credit' else 'pay'
    sign = '+' if kind == 'credit' else '−'
    after_lbl = 'Nouveau solde' if kind == 'credit' else 'Reste à payer'
    if pending:
        after_lbl = 'Solde prévu'
    st = (badge('sync','En attente d’envoi','clock') if pending else badge('pay','Enregistré','check'))
    return f'''
<div style="flex:1;display:flex;flex-direction:column;align-items:center;padding:72px 24px 0;gap:14px;text-align:center" role="status" aria-live="assertive">
  <span style="width:80px;height:80px;border-radius:50%;background:var(--{'sync' if pending else col}-soft);color:var(--{'sync' if pending else col});display:flex;align-items:center;justify-content:center">{ic("clock" if pending else "check",40,2.6)}</span>
  <h1 class="h1">{title}</h1>
  <p class="t2" style="margin:0;font-size:17px;color:var(--ink)">{name}</p>
  {big(v, sign=sign, cls=f"amtbig c-{col}")}
  <div class="card" style="width:100%;padding:4px 16px;text-align:start;margin-top:8px">
    <div class="kv"><span class="k">Ancien solde</span>{amt(before, cls="t1")}</div>
    <div class="kv"><span style="font-weight:600">{after_lbl}</span>{amt(after, cls="h2")}</div>
  </div>
  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center">{st}<span class="cap">{meta}</span></div>
  {'<p class="cap" style="margin:0">Le solde définitif sera confirmé à la synchronisation.</p>' if pending else ''}
</div>
<div class="foot">
  <a class="btn b-ink" href="{primary_href}">Terminé</a>
  <a class="btn b-ghost" href="{second_href}">{second}</a>
  <a class="btn b-text" href="M18-Corriger.dc.html" style="min-height:40px;font-size:15px">Une erreur ? Corriger</a>
</div>'''

add('M09-Succes-credit.dc.html', 'Crédit ajouté', success('credit','Crédit ajouté','Hassan Benali',28,120,148,'Aujourd’hui 14:32 · Réf. K-7F3A · SMS envoyé','M05-Accueil.dc.html','Voir le compte de Hassan','M14-Client.dc.html'))

add('M09b-Succes-comptant.dc.html', 'Vente comptant', f'''
<div style="flex:1;display:flex;flex-direction:column;align-items:center;padding:96px 24px 0;gap:14px;text-align:center" role="status">
  <span style="width:80px;height:80px;border-radius:50%;background:var(--sunken);display:flex;align-items:center;justify-content:center">{ic("check",40,2.6)}</span>
  <h1 class="h1">Vente comptant notée</h1>{big(28)}
  <p class="t2" style="margin:0">Ajoutée aux ventes du jour : <bdi class="num" dir="ltr">2 478,00 MAD</bdi></p>
  <p class="cap" style="margin:0">Aucun compte client n’est modifié.</p>
</div>
<div class="foot"><a class="btn b-ink" href="M06-Vente-montant.dc.html">Nouvelle vente</a><a class="btn b-ghost" href="M05-Accueil.dc.html">Accueil</a></div>''')

add('M10-Limite-depassee.dc.html', 'Limite dépassée', picker_body() + f'''
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="lt">
  <div class="grab"></div>
  <div style="display:flex;gap:12px;align-items:flex-start"><span class="ic-c bg-warn">{ic("alert",22)}</span><div><h2 class="h2" id="lt">Ce crédit dépasse la limite de Naima</h2><p class="t2" style="margin:4px 0 0">La limite est de <bdi class="num" dir="ltr">500,00 MAD</bdi>.</p></div></div>
  <div>
    <div class="kv"><span class="k">Solde actuel</span>{amt(472, cls="t1")}</div>
    <div class="kv"><span class="k">Ce crédit</span>{amt(28, cls="t1 c-credit", sign="+")}</div>
    <div class="kv"><span class="k">Nouveau solde</span>{amt(500, cls="t1")}</div>
  </div>
  <div class="banner bg-warn" style="border-radius:10px">{ic("alert",20)}<span>Avec ce crédit, Naima atteint sa limite. Un montant plus élevé demandera l’accord du propriétaire.</span></div>
  <a class="btn b-credit" href="M09-Succes-credit.dc.html">Ajouter quand même · <bdi class="num" dir="ltr">28,00 MAD</bdi></a>
  <div class="foot2"><a class="btn b-ghost sm" href="M06-Vente-montant.dc.html">Changer le montant</a><a class="btn b-ghost sm" href="M05-Accueil.dc.html">Annuler</a></div>
  <p class="cap" style="margin:0;text-align:center">Vendeur : ce bouton devient « Demander l’accord d’Ahmed ».</p>
</section>''')

# ---------------- Customers ----------------
add('M11-Nouveau-client.dc.html', 'Nouveau client', f'''
{top("Nouveau client", "M13-Carnet.dc.html")}
<div class="scroll" style="gap:20px">
  <a class="btn b-ghost sm" href="#contacts">{ic("contacts",20)}Choisir dans mes contacts</a>
  <div><label class="lbl" for="cn">Nom</label><div class="field focus"><input id="cn" value="Khadija Ouazzani" autocomplete="name"></div></div>
  <div><label class="lbl" for="cp">Téléphone</label><div class="field" dir="ltr"><span class="num" style="color:var(--ink2);font-weight:500">+212</span><input id="cp" class="num" inputmode="tel" value="6 70 11 52 08"></div>
  <p class="cap" style="margin:6px 0 0">Le client recevra son solde sur ce numéro.</p></div>
  <div><p class="lbl">Limite de crédit</p>
  <div class="chips"><span class="chip">200</span><span class="chip on">{ic("check",16,2.6)}500</span><span class="chip">1 000</span><span class="chip">Sans limite</span><span class="chip">Autre…</span></div></div>
  <div class="card pad" style="display:flex;gap:12px;align-items:center"><div class="grow"><div class="t1">Informer Khadija par SMS</div><div class="cap">Elle pourra voir son compte avec un lien</div></div><span class="toggle on" role="switch" aria-checked="true" aria-label="Informer par SMS"><i></i></span></div>
</div>
<div class="foot"><a class="btn b-ink" href="M14-Client.dc.html">Créer le client</a></div>''')

add('M12-Doublon.dc.html', 'Client déjà enregistré', f'''
{top("Nouveau client", "M13-Carnet.dc.html")}
<div class="scroll" style="gap:20px">
  <div><label class="lbl" for="cn2">Nom</label><div class="field"><input id="cn2" value="Hassan B."></div></div>
  <div><label class="lbl" for="cp2">Téléphone</label><div class="field err" dir="ltr" aria-describedby="dup"><span class="num" style="color:var(--ink2);font-weight:500">+212</span><input id="cp2" class="num" value="6 61 98 22 14" aria-invalid="true"></div></div>
  <div class="card" id="dup" role="alert" style="border:2px solid var(--warn);overflow:hidden">
    <div class="banner bg-warn">{ic("alert",20)}<span>Ce numéro est déjà dans votre carnet.</span></div>
    <div style="display:flex;align-items:center;gap:12px;padding:12px 16px"><span class="av">HB</span><div class="grow"><div class="t1">Hassan Benali</div><div class="cap">Client depuis mars 2026 · dernier achat aujourd’hui</div></div>{amt(148, cls="t1")}</div>
    <div style="padding:0 16px 16px;display:flex;flex-direction:column;gap:8px">
      <a class="btn b-ink sm" href="M14-Client.dc.html">Ouvrir le compte de Hassan</a>
      <a class="btn b-text" href="M11-Nouveau-client.dc.html" style="min-height:44px">Changer le numéro</a>
    </div>
  </div>
  <p class="cap" style="margin:0">Un numéro = un client. Cela évite d’avoir deux comptes et deux soldes pour la même personne.</p>
</div>
<div class="foot"><span class="btn b-dis" aria-disabled="true">Créer le client</span></div>''')

CARNET_ROWS = (cust_row('MT','Mustapha Tazi','Dernier paiement il y a 32 j',620,badge('err','En retard','clock'))
 + cust_row('NB','Naima Berrada','Hier · achat 28,00',472,badge('warn','Proche limite','alert'))
 + cust_row('YA','Youssef Amrani','Il y a 5 j · relancé',310,badge('neutral','Relancé','send'))
 + cust_row('SC','Salma Chraibi','Il y a 2 j',265,'')
 + cust_row('HB','Hassan Benali','Aujourd’hui · achat 28,00',148,'')
 + cust_row('FZ','Fatima Zahra El Idrissi','Aujourd’hui · paiement',85,'')
 + cust_row('RA','Rachid Alaoui','Aujourd’hui',46.5,''))

add('M13-Carnet.dc.html', 'Carnet', f'''
{top("Carnet", None, f'<a class="ib" href="M11-Nouveau-client.dc.html" aria-label="Nouveau client">{ic("userplus",24)}</a>')}
<div class="scroll" style="gap:12px;padding:0">
  <div style="padding:0 16px;display:flex;flex-direction:column;gap:12px">
  <div class="field">{ic("search",22)}<input aria-label="Rechercher" placeholder="Nom ou téléphone"></div>
  <div style="display:flex;justify-content:space-between;align-items:baseline"><span class="t2">On vous doit</span>{amt(4850, cls="h2")}</div>
  <div class="chips" style="flex-wrap:nowrap;overflow:hidden"><span class="chip on">Doivent · 18</span><span class="chip">En retard · 3</span><span class="chip">Proche limite · 2</span><span class="chip">Tous · 64</span></div>
  <div style="display:flex;justify-content:space-between" class="cap"><span>Trié par : montant le plus élevé</span><a href="#tri">Changer</a></div>
  </div>
  <div style="border-top:1px solid var(--line)">{CARNET_ROWS}</div>
</div>
{nav(1)}''')

PROFILE_HIST = (tx_row('credit','Achat','Aujourd’hui 14:32 · Ahmed',28,148,href='M17-Historique.dc.html')
  + tx_row('pay','Paiement','Hier 19:05 · espèces',50,120,href='M17-Historique.dc.html')
  + tx_row('rev','Correction · achat du 28 sept.','72,00 → 27,00 · Ahmed',45,170,href='M17-Historique.dc.html'))

add('M14-Client.dc.html', 'Fiche client', f'''
{top("", "M13-Carnet.dc.html", f'<a class="ib" href="#menu" aria-label="Plus d’options">{ic("more",24)}</a>')}
<div class="scroll" style="gap:14px">
  <div style="display:flex;align-items:center;gap:12px"><span class="av lg">HB</span><div class="grow"><h1 class="h2">Hassan Benali</h1><div class="cap num" dir="ltr" style="text-align:start">06 61 98 22 14</div></div>
    <a class="ib box" href="tel:+212661982214" aria-label="Appeler Hassan">{ic("phone",20)}</a><a class="ib box" href="#msg" aria-label="Envoyer un message">{ic("msg",20)}</a></div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:10px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span class="t2" style="font-weight:600;color:var(--ink)">Hassan vous doit</span>{badge("pay","À jour","check")}</div>
    {big(148)}
    {limit_bar(148,500)}
    <p class="cap" style="margin:0">Dernier paiement : hier, <bdi class="num" dir="ltr">50,00 MAD</bdi></p>
  </div>
  <div class="foot2">
    <a class="btn b-credit" href="M06-Vente-montant.dc.html">{ic("up",22,2.4)}Crédit</a>
    <a class="btn b-pay" href="M15-Paiement-montant.dc.html">{ic("down",22,2.4)}Paiement</a>
  </div>
  <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
    <a class="btn b-ghost sm" href="#relance" style="flex-direction:column;gap:2px;min-height:64px;font-size:14px">{ic("send",20)}Rappel</a>
    <a class="btn b-ghost sm" href="#qr" style="flex-direction:column;gap:2px;min-height:64px;font-size:14px">{ic("qr",20)}QR client</a>
    <a class="btn b-ghost sm" href="#limite" style="flex-direction:column;gap:2px;min-height:64px;font-size:14px">{ic("sliders",20)}Limite</a>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">Historique</h2><a class="cap" href="M17-Historique.dc.html">Tout voir</a></div>
  <div class="list">{PROFILE_HIST}</div>
</div>''')

# ---------------- Payment ----------------
add('M15-Paiement-montant.dc.html', 'Encaisser un paiement', f'''
{top("Paiement de Hassan", "M14-Client.dc.html")}
<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:0 16px">
  <p class="t2" style="margin:0">Hassan doit <bdi class="num" dir="ltr" style="font-weight:600;color:var(--ink)">148,00 MAD</bdi></p>
  <div role="status" aria-live="polite">{big(50, cls="amtbig c-pay")}</div>
  <div class="chips" style="justify-content:center"><span class="chip">Tout · 148,00</span><span class="chip">100</span><span class="chip on">50</span></div>
  <p class="t2" style="margin:6px 0 0">Il restera <bdi class="num" dir="ltr" style="font-weight:600;color:var(--ink)">98,00 MAD</bdi></p>
</div>
{keypad()}
<div class="foot" style="padding-top:8px"><a class="btn b-pay" href="M16-Succes-paiement.dc.html">Enregistrer le paiement · <bdi class="num" dir="ltr">50,00 MAD</bdi></a></div>''')

add('M16-Succes-paiement.dc.html', 'Paiement enregistré', success('pay','Paiement enregistré','Hassan Benali',50,148,98,'14:40 · Réf. P-2C91 · reçu envoyé par SMS','M14-Client.dc.html','Partager le reçu','#share'))

LEDGER = f'''
<div class="day"><span>Aujourd’hui</span></div>
{tx_row('credit','Achat · Pain, lait, sucre','14:32 · Ahmed',28,148)}
<div class="day"><span>Hier</span></div>
{tx_row('pay','Paiement · espèces','19:05 · Ahmed',50,120)}
<div class="day"><span>28 sept.</span></div>
{tx_row('rev','Correction · achat de 09:48','72,00 → 27,00 · montant erroné · Ahmed 11:20',45,170, extra=f'<div style="margin-top:4px">{badge("neutral","Correction","undo")}</div>')}
{tx_row('credit','Achat','09:48 · Karim',72,215, extra='struck' + f'<div style="margin-top:4px">{badge("neutral","Corrigé")}</div>')}
<div class="day"><span>21 sept.</span></div>
{tx_row('pay','Paiement · carte','16:02 · en ligne',200,143)}
'''
LEDGER_BEFORE = f'''
<div class="day"><span>28 sept.</span></div>
{tx_row('credit','Achat','09:48 · Karim',72,215)}
<div class="day"><span>21 sept.</span></div>
{tx_row('pay','Paiement · carte','16:02 · en ligne',200,143)}
'''
add('M17-Historique.dc.html', 'Historique client', f'''
{top("Historique · Hassan", "M14-Client.dc.html", f'<a class="ib" href="#export" aria-label="Exporter le relevé">{ic("download",22)}</a>')}
<div style="padding:0 16px 8px;display:flex;flex-direction:column;gap:10px">
  <div class="seg" role="tablist"><a class="on" href="#" role="tab" aria-selected="true">Tout</a><a href="#" role="tab">Achats</a><a href="#" role="tab">Paiements</a></div>
  <div style="display:flex;justify-content:space-between"><span class="t2">Solde actuel</span>{amt(148, cls="t1")}</div>
</div>
<div style="flex:1;overflow:hidden;border-top:1px solid var(--line);background:var(--surface)">{LEDGER}</div>''')

add('M18-Corriger.dc.html', 'Corriger une opération', f'''
{top("Historique · Hassan", "M17-Historique.dc.html")}
<div style="flex:1;overflow:hidden;background:var(--surface)">{LEDGER_BEFORE}</div>
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="ct">
  <div class="grab"></div>
  <div><h2 class="h2" id="ct">Corriger cet achat</h2><p class="t2" style="margin:4px 0 0">Achat de <bdi class="num" dir="ltr">72,00 MAD</bdi> · 28 sept. 09:48 · Karim</p></div>
  <p class="sec">Quel est le problème ?</p>
  <div style="display:flex;flex-direction:column;gap:8px">
    <div class="opt on"><span class="radio on"><i></i></span><span class="grow">Mauvais montant</span></div>
    <div class="opt"><span class="radio"></span><span class="grow">Mauvais client</span></div>
    <div class="opt"><span class="radio"></span><span class="grow">Noté deux fois</span></div>
  </div>
  <div><label class="lbl" for="nm">Bon montant</label><div class="field focus" dir="ltr"><input id="nm" class="num" value="27,00"><span class="t2">MAD</span></div></div>
  <div class="card" style="padding:4px 14px;background:var(--bg)">
    <div class="kv"><span class="k">Annulation</span>{amt(72, cls="t1", sign="−")}</div>
    <div class="kv"><span class="k">Nouvel achat</span>{amt(27, cls="t1 c-credit", sign="+")}</div>
    <div class="kv"><span style="font-weight:600">Nouveau solde</span>{amt(170, cls="t1")}</div>
  </div>
  <p class="cap" style="margin:0">{ic("shield",14)} L’achat d’origine reste visible. Hassan reçoit un SMS de correction.</p>
  <a class="btn b-ink" href="M17-Historique.dc.html">Corriger</a>
</section>''')

ACT = f'''
<div class="day"><span>Aujourd’hui</span><span class="num"><bdi class="c-credit">+200,00</bdi> · <bdi class="c-pay">−400,00</bdi></span></div>
{tx_row('credit','Hassan Benali','14:32 · Ahmed',28,href='M14-Client.dc.html')}
{tx_row('pay','Fatima Zahra El Idrissi','14:07 · Ahmed · espèces',100,href='M14-Client.dc.html')}
{tx_row('pay','Salma Chraibi','12:15 · en ligne',300,href='M14-Client.dc.html', extra=f'<div style="margin-top:4px">{badge("pay","Payé en ligne","card")}</div>')}
{tx_row('credit','Rachid Alaoui','10:12 · Karim',46.5,href='M14-Client.dc.html')}
{tx_row('credit','Naima Berrada','09:30 · Karim',125.5,href='M14-Client.dc.html')}
<div class="day"><span>Hier</span><span class="num"><bdi class="c-credit">+380,00</bdi> · <bdi class="c-pay">−250,00</bdi></span></div>
{tx_row('pay','Hassan Benali','19:05 · Ahmed',50,href='M14-Client.dc.html')}
'''
add('M19-Activite.dc.html', 'Activité', f'''
{top("Activité", None, f'<a class="ib" href="#filtre" aria-label="Filtrer par vendeur ou date">{ic("sliders",22)}</a>')}
<div style="padding:0 16px 8px"><div class="seg" role="tablist"><a class="on" href="#" role="tab" aria-selected="true">Tout</a><a href="#" role="tab">Crédits</a><a href="#" role="tab">Paiements</a></div></div>
<div style="flex:1;overflow:hidden;border-top:1px solid var(--line);background:var(--surface)">{ACT}</div>
{nav(3)}''')

def menu_row(icon, t, sub='', href='#', right=None):
    r = right if right is not None else f'<span class="cap">{ic("chev",18)}</span>'
    s = f'<div class="cap">{sub}</div>' if sub else ''
    return f'<a class="row" href="{href}"><span class="ic-c bg-neutral">{ic(icon,20)}</span><div class="grow"><div class="t1">{t}</div>{s}</div>{r}</a>'

add('M20-Plus.dc.html', 'Plus', f'''
{top("Plus")}
<div class="scroll" style="gap:14px">
  <div class="card pad" style="display:flex;gap:12px;align-items:center"><span class="av lg">AH</span><div class="grow"><div class="t1">Ahmed Haddad</div><div class="cap">Propriétaire · Hanout Al Baraka</div></div></div>
  <div class="list">
    {menu_row('chart','Rapports','Crédit, encaissements, ancienneté','M21-Rapports.dc.html')}
    {menu_row('users','Équipe','2 vendeurs','M22-Equipe.dc.html')}
    {menu_row('sliders','Règles de crédit','Limite par défaut 500 · retard après 30 j','M23-Regles-credit.dc.html')}
    {menu_row('cloud','Synchronisation','Tout est à jour','M25-Synchro.dc.html')}
  </div>
  <div class="list">
    {menu_row('store','Ma boutique','Nom, quartier, QR de la boutique')}
    {menu_row('msg','Messages aux clients','SMS de crédit, paiement, rappel')}
    {menu_row('globe','Langue','Français', right=f'<span class="t2">FR · <span lang="ar">العربية</span></span>')}
    {menu_row('lock','Sécurité','Code d’accès, appareils connectés')}
  </div>
  <div class="list">{menu_row('help','Aide','Écrire au support')}{menu_row('logout','Se déconnecter','',right='')}</div>
</div>
{nav(4)}''')

def bars():
    data = [(120,80),(200,150),(90,260),(310,120),(180,200),(240,90),(200,400)]
    days = ['V','S','D','L','M','M','J']
    mx = 420
    cols = []
    for (c, p), d in zip(data, days):
        cols.append(f'<div style="display:flex;flex-direction:column;align-items:center;gap:6px;flex:1"><div style="height:140px;display:flex;align-items:flex-end;gap:3px">'
                    f'<span style="width:12px;height:{round(c/mx*140)}px;background:var(--credit);border-radius:3px 3px 0 0"></span>'
                    f'<span style="width:12px;height:{round(p/mx*140)}px;background:var(--pay);border-radius:3px 3px 0 0;opacity:.85"></span></div><span class="cap">{d}</span></div>')
    return '<div style="display:flex;gap:4px" role="img" aria-label="Crédit donné et encaissé par jour sur 7 jours">' + ''.join(cols) + '</div>'

add('M21-Rapports.dc.html', 'Rapports', f'''
{top("Rapports", "M20-Plus.dc.html", f'<a class="ib" href="#export" aria-label="Exporter">{ic("download",22)}</a>')}
<div class="scroll" style="gap:14px">
  <div class="seg"><a href="#">Aujourd’hui</a><a class="on" href="#">7 jours</a><a href="#">30 jours</a></div>
  <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
    <div class="card pad"><div class="cap">Crédit donné</div><div class="h2 num c-credit">1 340,00</div></div>
    <div class="card pad"><div class="cap">Encaissé</div><div class="h2 num c-pay">1 300,00</div></div>
    <div class="card pad"><div class="cap">On vous doit</div><div class="h2 num">4 850,00</div></div>
    <div class="card pad"><div class="cap">Taux de remboursement</div><div class="h2 num">97 %</div></div>
  </div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:12px">
    <div style="display:flex;justify-content:space-between"><span class="t1">Par jour</span><span class="cap" style="display:flex;gap:10px"><span><span style="display:inline-block;width:10px;height:10px;background:var(--credit);border-radius:2px"></span> Crédit</span><span><span style="display:inline-block;width:10px;height:10px;background:var(--pay);border-radius:2px"></span> Encaissé</span></span></div>
    {bars()}
  </div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:10px">
    <span class="t1">Depuis combien de temps ?</span>
    <div class="bar" style="height:14px"><span style="width:62%;background:var(--pay)"></span><span style="width:25%;background:var(--warn)"></span><span style="width:13%;background:var(--err)"></span></div>
    <div class="kv"><span class="k">Moins de 30 jours</span><span class="num t1">3 010,00</span></div>
    <div class="kv"><span class="k">30 à 60 jours</span><span class="num t1">1 220,00</span></div>
    <div class="kv"><span class="k">Plus de 60 jours</span><span class="num t1">620,00</span></div>
  </div>
</div>''')

add('M22-Equipe.dc.html', 'Équipe', f'''
{top("Équipe", "M20-Plus.dc.html")}
<div class="scroll" style="gap:14px">
  <div class="list">
    <div class="row"><span class="av">AH</span><div class="grow"><div class="t1">Ahmed Haddad</div><div class="cap">Vous</div></div>{badge("neutral","Propriétaire")}</div>
    <a class="row" href="#"><span class="av">KS</span><div class="grow"><div class="t1">Karim Sabri</div><div class="cap">Actif · dernière opération 10:12</div></div>{badge("neutral","Vendeur")}</a>
    <a class="row" href="#"><span class="av">ZE</span><div class="grow"><div class="t1">Zineb El Fassi</div><div class="cap">Invitation envoyée</div></div>{badge("sync","En attente","clock")}</a>
  </div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:8px">
    <span class="t1">Un vendeur peut</span>
    <div class="t2" style="display:flex;gap:8px;align-items:center;color:var(--ink)">{ic("check",18,2.4,"c-pay")}Ajouter un crédit, encaisser, créer un client</div>
    <span class="t1" style="margin-top:6px">Un vendeur ne peut pas</span>
    <div class="t2" style="display:flex;gap:8px;align-items:center;color:var(--ink)">{ic("x",18,2.4,"c-err")}Corriger une opération</div>
    <div class="t2" style="display:flex;gap:8px;align-items:center;color:var(--ink)">{ic("x",18,2.4,"c-err")}Dépasser une limite ou la changer</div>
    <div class="t2" style="display:flex;gap:8px;align-items:center;color:var(--ink)">{ic("x",18,2.4,"c-err")}Voir les rapports et le total dû</div>
  </div>
</div>
<div class="foot"><a class="btn b-ink" href="#">{ic("userplus",22)}Ajouter un vendeur</a></div>''')

add('M23-Regles-credit.dc.html', 'Règles de crédit', f'''
{top("Règles de crédit", "M20-Plus.dc.html")}
<div class="scroll" style="gap:16px">
  <div><p class="lbl">Limite par défaut pour un nouveau client</p><div class="chips"><span class="chip">200</span><span class="chip on">{ic("check",16,2.6)}500</span><span class="chip">1 000</span><span class="chip">Sans limite</span></div></div>
  <div><p class="lbl">Un client est « en retard » après</p><div class="chips"><span class="chip">15 jours</span><span class="chip on">{ic("check",16,2.6)}30 jours</span><span class="chip">60 jours</span></div><p class="cap" style="margin:6px 0 0">Sans paiement depuis cette durée.</p></div>
  <div class="list">
    <div class="row"><div class="grow"><div class="t1">Dépasser la limite</div><div class="cap">Seulement avec votre accord</div></div><span class="toggle on" role="switch" aria-checked="true" aria-label="Dépasser la limite avec accord"><i></i></span></div>
    <div class="row"><div class="grow"><div class="t1">SMS à chaque crédit</div><div class="cap">Le client voit le montant et son solde</div></div><span class="toggle on" role="switch" aria-checked="true" aria-label="SMS à chaque crédit"><i></i></span></div>
    <div class="row"><div class="grow"><div class="t1">Rappel automatique</div><div class="cap">1 fois par mois aux clients en retard</div></div><span class="toggle" role="switch" aria-checked="false" aria-label="Rappel automatique"><i></i></span></div>
  </div>
</div>''')

# ---------------- Offline ----------------
add('M24-Hors-ligne-accueil.dc.html', 'Accueil hors ligne', home_body(offline=True))
add('M24b-Hors-ligne-succes.dc.html', 'Crédit enregistré hors ligne', success('credit','Crédit enregistré','Hassan Benali',28,120,148,'14:32 · sera envoyé au retour du réseau','M24-Hors-ligne-accueil.dc.html','Voir le compte de Hassan','M14-Client.dc.html', pending=True))

add('M25-Synchro.dc.html', 'Synchronisation', f'''
{top("Synchronisation", "M24-Hors-ligne-accueil.dc.html")}
{offline_banner(href="#")}
<div class="scroll" style="gap:14px;padding-top:12px">
  <div class="card pad" style="display:flex;gap:12px;align-items:center"><span class="ic-c bg-sync">{ic("clock",22)}</span><div class="grow"><div class="t1">3 opérations à envoyer</div><div class="cap">Dernier envoi réussi : aujourd’hui 14:02</div></div></div>
  <h2 class="sec">À vérifier · 1</h2>
  <div class="card" style="border:2px solid var(--err);overflow:hidden">
    {tx_row('credit','Naima Berrada','13:58 · Karim',60, extra=f'<div style="margin-top:4px">{badge("err","Refusé","x")}</div>')}
    <div style="padding:0 16px 14px;display:flex;flex-direction:column;gap:10px">
      <p class="t2" style="margin:0;color:var(--ink)">Le serveur a refusé ce crédit : la limite de Naima était déjà atteinte. Son solde n’a pas changé.</p>
      <div class="foot2"><a class="btn b-ink sm" href="#">Valider en dépassant</a><a class="btn b-ghost sm" href="#">Supprimer</a></div>
    </div>
  </div>
  <h2 class="sec">En attente · 3</h2>
  <div class="list">
    {tx_row('credit','Hassan Benali','14:32 · Ahmed',28, extra=f'<div style="margin-top:4px">{badge("sync","En attente","clock")}</div>')}
    {tx_row('pay','Salma Chraibi','14:20 · Ahmed',100, extra=f'<div style="margin-top:4px">{badge("sync","En attente","clock")}</div>')}
    {tx_row('credit','Rachid Alaoui','14:11 · Karim',12.5, extra=f'<div style="margin-top:4px">{badge("sync","En attente","clock")}</div>')}
  </div>
  <p class="cap" style="margin:0">Rien à faire : l’envoi se fait seul dès que le réseau revient. Chaque opération n’est comptée qu’une fois.</p>
</div>
<div class="foot"><a class="btn b-ghost" href="#">{ic("refresh",20)}Réessayer maintenant</a></div>''')

add('M28-Scanner.dc.html', 'Scanner le QR client', f'''
<div style="flex:1;background:#101512;display:flex;flex-direction:column;color:#fff">
  <header class="top"><a class="ib" href="M07-Choisir-client.dc.html" aria-label="Fermer" style="color:#fff">{ic("x",26)}</a><h1 style="color:#fff">Scanner le QR du client</h1></header>
  <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px">
    <div style="width:260px;height:260px;position:relative">
      <span style="position:absolute;top:0;left:0;width:48px;height:48px;border-top:4px solid #fff;border-left:4px solid #fff;border-radius:12px 0 0 0"></span>
      <span style="position:absolute;top:0;right:0;width:48px;height:48px;border-top:4px solid #fff;border-right:4px solid #fff;border-radius:0 12px 0 0"></span>
      <span style="position:absolute;bottom:0;left:0;width:48px;height:48px;border-bottom:4px solid #fff;border-left:4px solid #fff;border-radius:0 0 0 12px"></span>
      <span style="position:absolute;bottom:0;right:0;width:48px;height:48px;border-bottom:4px solid #fff;border-right:4px solid #fff;border-radius:0 0 12px 0"></span>
    </div>
    <p style="margin:0;font-size:16px;text-align:center;max-width:280px">Placez le QR affiché sur le téléphone du client dans le cadre.</p>
  </div>
  <div style="padding:16px 16px 32px;display:flex;flex-direction:column;gap:8px">
    <a class="btn" href="M07-Choisir-client.dc.html" style="background:rgba(255,255,255,.12);color:#fff">{ic("search",20)}Chercher par nom à la place</a>
  </div>
</div>''')
