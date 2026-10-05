from gen_lib import *

B = {}
def addb(name, title, body, w, h):
    B[name] = (title, body, {'w': w, 'h': h, 'root_cls': 'pg'})

FLOWS = [
 ('1','Inscription du marchand','M01-Bienvenue.dc.html','Bienvenue → Téléphone → Code → Boutique → Carnet vide'),
 ('2','Créer un client','M11-Nouveau-client.dc.html','Carnet → Nouveau client → (doublon) → Fiche client'),
 ('3','Noter un crédit','M05-Accueil.dc.html','Accueil → Montant → À crédit → Client → Confirmer → Succès'),
 ('4','Encaisser un paiement','M14-Client.dc.html','Fiche client → Paiement → Montant → Succès'),
 ('5','Le client voit son solde','C01-Acces-client.dc.html','Lien SMS → Code → Mon compte → Historique → Détail'),
 ('6','Le client paie','C02-Accueil-client.dc.html','Mon compte → Payer → En cours → Réussi / Échoué'),
 ('7','Crédit hors ligne','M24-Hors-ligne-accueil.dc.html','Hors ligne → Crédit en attente → Synchronisation'),
 ('8','Corriger une opération','M17-Historique.dc.html','Historique → Corriger → Annulation + nouvel achat'),
]
flow_cards = ''.join(f'''<a href="{h}" style="text-decoration:none;color:inherit" class="card pad"><div style="display:flex;gap:12px;align-items:center"><span class="av" style="background:var(--ink);color:#fff">{n}</span><div class="grow"><div class="t1" style="white-space:normal">{t}</div><div class="cap">{d}</div></div>{ic("chev",20)}</div></a>''' for n, t, h, d in FLOWS)

addb('Main.dc.html', 'KREDI Morocco — Phase 1', f'''
<div style="display:flex;gap:16px;align-items:center"><span style="width:56px;height:56px;border-radius:12px;background:var(--ink);color:#fff;display:flex;align-items:center;justify-content:center">{ic("book",30)}</span><div><p class="cap" style="margin:0">Phase 1 · Conception produit · octobre 2026</p><h1 class="ds-h">KREDI Morocco</h1></div></div>
<p style="font-size:22px;max-width:900px;margin:0;line-height:1.4">Le carnet de crédit du hanout, sur téléphone. Un geste principal : <b>noter un crédit en 4 touches</b>, sans changer la façon de travailler du commerçant.</p>
<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px">{flow_cards}</div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px">
  <div class="card pad"><div class="cap">Écrans haute fidélité</div><div class="h2">49</div></div>
  <div class="card pad"><div class="cap">Langues</div><div class="h2">FR · <span lang="ar">العربية</span> (RTL)</div></div>
  <div class="card pad"><div class="cap">Crédit noté en</div><div class="h2">4 touches + montant</div></div>
  <div class="card pad"><div class="cap">Spécification complète</div><div class="h2" style="font-size:16px">docs/design/KREDI_Phase1_UX_Spec.md</div></div>
</div>
<p class="cap" style="margin:0">Appuyez sur Lecture sur un écran marqué en bleu pour parcourir le prototype. Les moyens de paiement et fournisseurs SMS sont des emplacements à confirmer.</p>''', 1280, 1000)

# ---------------- IA ----------------
def node(t, sub='', dark=False, w=None):
    st = 'background:var(--ink);color:#fff;border-color:var(--ink)' if dark else ''
    ww = f'width:{w}px;' if w else ''
    s = f'<div class="cap" style="{"color:#cfd4d0" if dark else ""}">{sub}</div>' if sub else ''
    return f'<div class="box" style="{ww}{st}">{t}{s}</div>'

addb('IA-Navigation.dc.html', 'Architecture de l’information', f'''
<h1 class="ds-h">Architecture de l’information</h1>
<p class="p" style="font-size:18px;max-width:1000px">7 rubriques proposées → 4 onglets + 1 bouton d’action. « Clients » et « Crédit » fusionnent dans le <b>Carnet</b> (la liste des clients triée par ce qu’ils doivent). « Paiements » rejoint <b>Activité</b>. Rapports, équipe et réglages passent sous <b>Plus</b>.</p>
<div style="display:flex;flex-direction:column;gap:14px">
  <p class="sec">Marchand · barre du bas</p>
  <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:16px;align-items:start">
    <div style="display:flex;flex-direction:column;gap:8px">{node("Accueil","On vous doit · aujourd’hui",True)}{node("À suivre","retard, proche limite")}{node("Dernières opérations")}{node("Synchronisation","depuis l’icône nuage")}{node("Notifications")}</div>
    <div style="display:flex;flex-direction:column;gap:8px">{node("Carnet","clients triés par montant dû",True)}{node("Recherche nom / tél.")}{node("Filtres : doivent, retard, limite, tous")}{node("Nouveau client")}{node("Fiche client","solde, limite, actions")}{node("Historique client · relevé")}{node("Corriger une opération","propriétaire")}</div>
    <div style="display:flex;flex-direction:column;gap:8px">{node("＋ Vente","bouton central",True)}{node("Montant (pavé)")}{node("Comptant → fini")}{node("À crédit → client → confirmer")}{node("Scanner QR client")}</div>
    <div style="display:flex;flex-direction:column;gap:8px">{node("Activité","tout ce qui s’est passé",True)}{node("Tout / Crédits / Paiements")}{node("Filtre vendeur, date")}{node("Détail opération · reçu")}</div>
    <div style="display:flex;flex-direction:column;gap:8px">{node("Plus","",True)}{node("Rapports","P1")}{node("Équipe","propriétaire")}{node("Règles de crédit")}{node("Ma boutique · QR boutique")}{node("Messages clients")}{node("Langue · Sécurité · Aide")}</div>
  </div>
  <p class="sec" style="margin-top:24px">Client · pas de barre de navigation (web, sans installation)</p>
  <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">{node("Lien SMS + code","entrée",True,220)}{node("Mon compte","vous devez · limite · payer",True,260)}{node("Payer","montant → moyen → résultat",False,240)}{node("Historique → détail → signaler",'',False,280)}{node("Mon QR",'',False,140)}{node("Profil · langue · SMS",'',False,200)}</div>
  <p class="sec" style="margin-top:24px">Rôles</p>
  <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px">
    <div class="card pad"><div class="t1">Propriétaire</div><div class="t2">Tout. Seul à corriger, dépasser ou changer une limite, gérer l’équipe, voir les rapports.</div></div>
    <div class="card pad"><div class="t1">Vendeur</div><div class="t2">Vente, crédit, paiement, nouveau client, recherche. Pas de total dû, pas de rapports, pas de correction.</div></div>
    <div class="card pad"><div class="t1">Client</div><div class="t2">Son compte dans une boutique, ses opérations, payer, signaler, son QR. Jamais sa propre limite.</div></div>
    <div class="card pad"><div class="t1">Multi-boutiques (P2)</div><div class="t2">Sélecteur de boutique dans l’en-tête de l’Accueil + vue « Toutes les boutiques » en lecture.</div></div>
  </div>
</div>''', 1440, 1240)

# ---------------- Wireframes ----------------
def wf(title, blocks):
    inner = ''.join(f'<div class="{c}" style="height:{h}px">{t}</div>' for t, h, c in blocks)
    return f'<div style="display:flex;flex-direction:column;gap:8px"><p class="t1" style="margin:0">{title}</p><div class="wf">{inner}</div></div>'

WF = [
 wf('Accueil', [('En-tête · boutique · sync · cloche',40,''),('On vous doit · total',90,''),('Ventes | Crédit | Encaissé',56,''),('[Crédit]   [Paiement]',56,'d'),('À suivre (3 lignes)',150,''),('Dernières opérations',110,''),('Barre : 4 onglets + Vente',48,'')]),
 wf('Montant', [('← Nouvelle vente',40,''),('expression 12+8,50',24,'o'),('28,00 MAD',80,''),('notes / articles rapides',44,'o'),('Pavé 4×4',250,''),('[Comptant] [À crédit →]',56,'d')]),
 wf('Choisir client', [('← Crédit de 28 · pour qui ?',40,''),('Recherche',52,''),('[QR] [Nouveau client]',48,'o'),('Récents (solde, limite)',220,''),('Tous les clients',180,'')]),
 wf('Confirmer (feuille)', [('fond assombri',140,'o'),('Client + badge Achat',56,''),('+28,00',64,''),('Solde → Nouveau solde',110,''),('Barre limite',30,''),('SMS au client ☑',36,'o'),('[Confirmer 28,00]',56,'d')]),
 wf('Succès', [('✓',90,'o'),('Crédit ajouté · nom',50,''),('+28,00',60,''),('Ancien → Nouveau solde',100,''),('Réf · heure · SMS',30,'o'),('[Terminé]',56,'d'),('[Voir le compte]',56,''),('Corriger',30,'o')]),
 wf('Fiche client', [('← · nom · appeler · msg',56,''),('Doit 148 + limite',130,''),('[Crédit] [Paiement]',56,'d'),('Rappel | QR | Limite',60,'o'),('Historique (3)',200,'')]),
 wf('Client : mon compte', [('Bonjour · boutique · QR',50,''),('Vous devez 148 + limite',140,''),('[Payer]',56,'d'),('Dernières opérations',220,''),('Appeler la boutique',30,'o')]),
 wf('Client : payer', [('← Payer',40,''),('Vous devez',30,'o'),('Tout / partie / autre',230,''),('Moyen de paiement',170,''),('[Payer 148,00]',56,'d')]),
]
addb('Wireframes.dc.html', 'Maquettes fil de fer', f'''
<h1 class="ds-h">Maquettes fil de fer</h1>
<p class="p" style="font-size:18px">Structure avant le visuel : une action principale par écran (bloc foncé), le solde visible dès qu’il y a de l’argent, rien de critique derrière un menu.</p>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:28px">{"".join(WF)}</div>''', 1440, 1620)

# ---------------- Design system ----------------
def sw(name, hexv, token, use, dark_text=False):
    return f'<div class="sw"><div class="c" style="background:{hexv}"></div><div class="m"><b>{name}</b><br><span class="mono">{token}</span><br><span class="mono">{hexv}</span><br><span class="cap">{use}</span></div></div>'

COLORS = [
 ('Fond','#F3F3EF','color.background','Fond d’app'),('Surface','#FFFFFF','color.surface','Cartes, listes, feuilles'),('Creux','#EBEBE5','color.sunken','Pavé, onglets, avatars'),
 ('Encre','#15201B','color.text.primary · color.primary','Texte, bouton principal'),('Encre 2','#4C5751','color.text.secondary','Texte secondaire 7,5:1'),('Encre 3','#646C67','color.text.tertiary','Légendes 5,4:1'),
 ('Trait','#DDDED7','color.border','Séparateurs'),('Trait fort','#BFC2B9','color.border.strong','Champs, boutons fantômes'),
 ('Crédit','#A6450C','color.credit','Achats à crédit · 6,0:1'),('Crédit doux','#FBEADB','color.credit.soft','Badges crédit'),
 ('Paiement','#0E6B4A','color.payment · color.success','Paiements · 6,5:1'),('Paiement doux','#DFF0E7','color.payment.soft','Badges paiement'),
 ('Attention','#875800','color.warning','Proche limite'),('Erreur','#B42318','color.error','Retard, échec'),('Synchro','#2350A6','color.info · focus','En attente, focus'),
]
type_rows = [('Montant XL','44 / 600 / tnum','font.numeric.xl','<bdi class="num" dir="ltr" style="font-size:44px;font-weight:600">148<span class="dec">,00 MAD</span></bdi>'),
 ('Titre écran','26 / 600','font.heading.lg','<span style="font-size:26px;font-weight:600">Crédit ajouté</span>'),
 ('Titre section','20 / 600','font.heading','<span style="font-size:20px;font-weight:600">Hanout Al Baraka</span>'),
 ('Corps','16 / 400 · 1,45','font.body','<span>Notez qui vous doit, combien, et encaissez plus vite.</span>'),
 ('Libellé','15 / 600','font.label','<span style="font-size:15px;font-weight:600">Limite de crédit</span>'),
 ('Légende','13 / 400','font.caption','<span class="cap">Aujourd’hui 14:32 · Ahmed</span>'),
 ('Arabe corps','17 / 400','font.body (ar)','<span lang="ar" dir="rtl" style="font-family:\'IBM Plex Sans Arabic\';font-size:17px">الباقي عليك 148,00 درهم</span>')]
type_html = ''.join(f'<div style="display:grid;grid-template-columns:200px 200px 1fr;gap:16px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)"><div class="t1">{a}</div><div class="mono">{b}<br>{c}</div><div>{d}</div></div>' for a, b, c, d in type_rows)

spacing = ''.join(f'<div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start"><span style="width:{v}px;height:{v}px;background:var(--sync)"></span><span class="mono">{n} {v}</span></div>' for n, v in [('xs',4),('sm',8),('md',16),('lg',24),('xl',32),('2xl',48)])

addb('Design-System.dc.html', 'Système de design', f'''
<div><p class="cap" style="margin:0">KREDI · système « Carnet »</p><h1 class="ds-h">Système de design</h1></div>
<p class="p" style="font-size:18px;max-width:1100px">Sobre, lisible au soleil, rapide. Une encre presque noire porte les actions neutres ; deux couleurs seulement portent du sens financier : <b style="color:var(--credit)">terre cuite = ce qu’on vous doit augmente</b>, <b style="color:var(--pay)">vert = l’argent revient</b>. Elles ne sont jamais seules : flèche, signe +/− et mot les accompagnent toujours. Police : IBM Plex Sans + IBM Plex Sans Arabic (même dessin en latin et en arabe), chiffres tabulaires.</p>
<p class="ds-s">Couleurs</p>
<div class="ds-grid" style="grid-template-columns:repeat(5,minmax(0,1fr))">{"".join(sw(*c) for c in COLORS)}</div>
<p class="ds-s">Typographie</p>
<div class="card" style="padding:4px 20px">{type_html}</div>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px">
  <div class="card pad" style="display:flex;flex-direction:column;gap:12px"><p class="ds-s" style="font-size:18px">Espacement</p><div style="display:flex;gap:18px;align-items:flex-end">{spacing}</div></div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:12px"><p class="ds-s" style="font-size:18px">Rayons</p><div style="display:flex;gap:18px">
    <div style="display:flex;flex-direction:column;gap:6px"><span style="width:64px;height:64px;border:2px solid var(--ink);border-radius:6px"></span><span class="mono">sm 6</span></div>
    <div style="display:flex;flex-direction:column;gap:6px"><span style="width:64px;height:64px;border:2px solid var(--ink);border-radius:10px"></span><span class="mono">md 10</span></div>
    <div style="display:flex;flex-direction:column;gap:6px"><span style="width:64px;height:64px;border:2px solid var(--ink);border-radius:16px"></span><span class="mono">lg 16</span></div></div></div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:12px"><p class="ds-s" style="font-size:18px">Ombres</p><div style="display:flex;gap:18px">
    <div style="display:flex;flex-direction:column;gap:6px"><span style="width:96px;height:64px;background:#fff;border-radius:10px;box-shadow:0 1px 2px rgba(21,32,27,.10)"></span><span class="mono">sm · onglet actif</span></div>
    <div style="display:flex;flex-direction:column;gap:6px"><span style="width:96px;height:64px;background:#fff;border-radius:10px;box-shadow:0 -4px 24px rgba(0,0,0,.14)"></span><span class="mono">md · feuilles</span></div></div><p class="cap" style="margin:0">Pas d’ombre sur les cartes : un trait suffit.</p></div>
</div>
<p class="ds-s">Boutons · états</p>
<div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;align-items:center">
  <span class="btn b-ink">Terminé</span><span class="btn b-credit">{ic("up",20,2.4)}Crédit</span><span class="btn b-pay">{ic("down",20,2.4)}Paiement</span><span class="btn b-ghost">Secondaire</span><span class="btn b-danger">Supprimer</span><span class="btn b-text">Lien</span>
  <span class="btn b-ink" style="outline:3px solid var(--sync);outline-offset:3px">Focus clavier</span>
  <span class="btn b-credit" style="opacity:.92"><span style="width:20px;height:20px;border-radius:50%;border:3px solid rgba(255,255,255,.4);border-top-color:#fff"></span>Envoi…</span>
  <span class="btn b-dis" aria-disabled="true">Désactivé</span>
  <span class="btn b-pay">{ic("check",20,2.6)}Enregistré</span>
  <span class="btn b-ghost" style="border-color:var(--sync);color:var(--sync-ink)">{ic("clock",20)}En attente</span>
  <span class="btn b-danger">{ic("refresh",20)}Réessayer</span>
</div>
<p class="cap" style="margin:-24px 0 0">Hauteur 56 (principal) / 48 (secondaire), cible tactile ≥ 48×48. Un seul bouton plein par écran. Pendant l’envoi : spinner + libellé, bouton bloqué (anti double-saisie).</p>
<p class="ds-s">Badges · statut (jamais la couleur seule)</p>
<div class="chips">{badge("credit","Achat","up")}{badge("pay","Paiement","down")}{badge("neutral","Correction","undo")}{badge("warn","Ajustement","sliders")}{badge("pay","À jour","check")}{badge("warn","Proche limite","alert")}{badge("err","En retard","clock")}{badge("sync","En attente","clock")}{badge("err","Refusé","x")}{badge("warn","Contestée","flag")}{badge("neutral","Relancé","send")}</div>
<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px">
  <div style="display:flex;flex-direction:column;gap:12px"><p class="ds-s">Lignes d’opération</p><div class="list">
    {tx_row('credit','Achat · Pain, lait, sucre','Aujourd’hui 14:32 · Ahmed',28,148)}
    {tx_row('pay','Paiement · espèces','Hier 19:05',50,120)}
    {tx_row('rev','Correction · achat du 28 sept.','72,00 → 27,00 · montant erroné',45,170)}
    {tx_row('credit','Hassan Benali','14:32 · hors ligne',28, extra=f'<div style="margin-top:4px">{badge("sync","En attente","clock")}</div>')}
  </div></div>
  <div style="display:flex;flex-direction:column;gap:12px"><p class="ds-s">Lignes client · indicateur de limite</p><div class="list">
    {cust_row('MT','Mustapha Tazi','Dernier paiement il y a 32 j',620,badge('err','En retard','clock'))}
    {cust_row('NB','Naima Berrada','472 sur 500',472,badge('warn','Proche limite','alert'))}
    {cust_row('HB','Hassan Benali','Aujourd’hui',148,'')}
  </div><div class="card pad" style="display:flex;flex-direction:column;gap:14px">{limit_bar(148,500)}{limit_bar(430,500)}{limit_bar(500,500)}</div></div>
</div>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px">
  <div style="display:flex;flex-direction:column;gap:12px"><p class="ds-s">Champs</p>
    <div><label class="lbl">Par défaut</label><div class="field"><input value="Khadija Ouazzani"></div></div>
    <div><label class="lbl">Focus</label><div class="field focus"><input value="Hassan"></div></div>
    <div><label class="lbl">Erreur</label><div class="field err"><input value="6 61 98"></div><p class="cap c-err" style="margin:6px 0 0;display:flex;gap:6px;align-items:center">{ic("alert",16)}Le numéro doit avoir 9 chiffres après +212.</p></div>
    <div class="field">{ic("search",22)}<input placeholder="Nom ou téléphone" aria-label="Recherche"></div>
  </div>
  <div style="display:flex;flex-direction:column;gap:12px"><p class="ds-s">Pavé numérique</p><div class="card" style="padding:8px 0">{keypad()}</div><p class="cap" style="margin:0">Touches 60 px, disposition téléphone (1 en haut). « + » additionne les articles, « C » efface tout, « = » affiche le total. Saisie en centimes, jamais de virgule flottante.</p></div>
  <div style="display:flex;flex-direction:column;gap:12px"><p class="ds-s">Bandeaux · toasts</p>
    {offline_banner(href="#")}
    <div class="banner bg-warn" style="border-radius:10px">{ic("alert",20)}<span>Naima atteint sa limite avec ce crédit.</span></div>
    <div class="banner bg-err" style="border-radius:10px">{ic("x",20)}<span>Le paiement n’a pas été enregistré. Le solde n’a pas changé.</span></div>
    <div class="banner" role="status" style="background:var(--ink);color:#fff;border-radius:10px">{ic("check",20,2.6)}<span class="grow">Rappel envoyé à Youssef</span><span style="text-decoration:underline">Annuler</span></div>
    <div class="banner bg-pay" style="border-radius:10px">{ic("cloud",20)}<span>Tout est synchronisé · 14:40</span></div>
    <div class="chips"><span class="chip on">Doivent · 18</span><span class="chip">En retard · 3</span></div>
    <div class="seg"><a class="on" href="#">Tout</a><a href="#">Crédits</a><a href="#">Paiements</a></div>
    <div style="display:flex;gap:12px;align-items:center"><span class="toggle on"><i></i></span><span class="toggle"><i></i></span><span class="radio on"><i></i></span><span class="radio"></span></div>
  </div>
</div>
<p class="ds-s">Icônes (trait 2 px, 24 px, style Lucide)</p>
<div style="display:flex;flex-wrap:wrap;gap:18px">{"".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:4px;width:72px">{ic(k,24)}<span class="cap" style="font-size:12px">{k}</span></div>' for k in ICONS)}</div>
''', 1440, 3560)

# ---------------- Messages ----------------
def msg(t_fr, t_ar, kind, ch):
    return f'''<div class="card pad" style="display:flex;flex-direction:column;gap:10px"><div style="display:flex;justify-content:space-between">{badge(kind[0],kind[1],kind[2])}<span class="cap">{ch}</span></div>
<p style="margin:0;font-size:16px">{t_fr}</p><p lang="ar" dir="rtl" style="margin:0;font-size:17px;font-family:'IBM Plex Sans Arabic'">{t_ar}</p></div>'''

addb('Messages.dc.html', 'Messages clients', f'''
<h1 class="ds-h">Messages aux clients</h1>
<p class="p" style="font-size:18px;max-width:1100px">Informer, jamais menacer. Chaque message dit : quoi, combien, le nouveau solde, la boutique, et un lien pour voir le détail. Pas de mot « dette » ni « retard » envoyé au client. Le lien ouvre le compte après un code SMS ; il ne contient aucun montant.</p>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px">
{msg("Hanout Al Baraka : votre achat de 28,00 MAD a été ajouté à votre compte. Votre solde est de 148,00 MAD. Détail : kredi.ma/c/•••","حانوت البركة: تزاد شرا ديال 28,00 درهم فالحساب ديالك. الباقي عليك 148,00 درهم. التفاصيل: kredi.ma/c/•••",("credit","Crédit ajouté","up"),"SMS / WhatsApp")}
{msg("Hanout Al Baraka : votre paiement de 50,00 MAD a été enregistré. Il vous reste 98,00 MAD. Merci !","حانوت البركة: تسجّل الخلاص ديالك 50,00 درهم. باقي عليك 98,00 درهم. شكرا!",("pay","Paiement","down"),"SMS / WhatsApp")}
{msg("Hanout Al Baraka : petit rappel, votre solde actuel est de 148,00 MAD. Vous pouvez payer en boutique ou ici : kredi.ma/c/•••","حانوت البركة: غير تذكير، الباقي عليك دابا 148,00 درهم. تقدر تخلّص فالحانوت ولا هنا: kredi.ma/c/•••",("neutral","Rappel","send"),"Envoyé par le commerçant")}
{msg("Hanout Al Baraka a corrigé un achat du 28 sept. : 72,00 → 27,00 MAD. Votre solde est de 170,00 MAD.","حانوت البركة صحّح شرا ديال 28 شتنبر: 72,00 ← 27,00 درهم. الباقي عليك 170,00 درهم.",("neutral","Correction","undo"),"Automatique")}
{msg("Hanout Al Baraka vous a ajouté à son carnet. Consultez votre compte à tout moment : kredi.ma/c/•••","حانوت البركة زادك فالكناش ديالو. شوف الحساب ديالك فأي وقت: kredi.ma/c/•••",("pay","Bienvenue","check"),"À la création")}
{msg("Votre code KREDI : 482 913. Ne le partagez avec personne, même pas la boutique.","الكود ديالك ف KREDI: 482 913. ما تعطيه لحتى واحد، حتى للحانوت.",("neutral","Code","lock"),"SMS uniquement")}
</div>''', 1440, 980)
