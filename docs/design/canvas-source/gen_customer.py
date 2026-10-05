from gen_lib import *

C = {}
def add(name, title, body, **kw):
    C[name] = (title, body, kw)

def chead(back=None, title=''):
    b = f'<a class="ib" href="{back}" aria-label="Retour">{ic("back")}</a>' if back else ''
    return f'<header class="top" style="padding-inline-start:{8 if back else 16}px">{b}<h1 style="padding:0 {8 if back else 0}px">{title}</h1></header>'

add('C01-Acces-client.dc.html', 'Accès client', f'''
<div style="flex:1;display:flex;flex-direction:column;padding:64px 24px 0;gap:22px">
  <div style="display:flex;gap:8px;justify-content:flex-end"><a class="chip on" href="#">FR</a><a class="chip" href="#" lang="ar">العربية</a></div>
  <span class="ic-c bg-neutral" style="width:56px;height:56px;border-radius:14px">{ic("store",28)}</span>
  <h1 class="h1">Hanout Al Baraka vous a ajouté à son carnet</h1>
  <p class="p">Pour voir votre compte, entrez le code envoyé au <bdi class="num" dir="ltr">06 •• •• 22 14</bdi>.</p>
  <div class="otp num" dir="ltr" role="group" aria-label="Code à 6 chiffres"><span>7</span><span>1</span><span>9</span><span>3</span><span>0</span><span class="cur"></span></div>
  <p class="cap" style="margin:0">{ic("lock",14)} Vous seul pouvez voir votre compte. Aucune application à installer.</p>
</div>
<div class="foot"><a class="btn b-ink" href="C02-Accueil-client.dc.html">Voir mon compte</a></div>''')

add('C02-Accueil-client.dc.html', 'Mon compte', f'''
<header class="top" style="padding-inline-start:16px"><div class="grow"><div class="cap">Bonjour Hassan</div><h1 style="padding:0;font-size:18px">Hanout Al Baraka</h1></div><a class="ib" href="C09-Mon-QR.dc.html" aria-label="Mon QR">{ic("qr",24)}</a><a class="ib" href="#profil" aria-label="Mon profil">{ic("user",24)}</a></header>
<div class="scroll" style="gap:14px">
  <div class="card pad" style="display:flex;flex-direction:column;gap:10px">
    <span class="t2" style="font-weight:600;color:var(--ink)">Vous devez</span>
    {big(148)}
    {limit_bar(148,500)}
    <p class="cap" style="margin:0">Mis à jour aujourd’hui à 14:32</p>
  </div>
  <a class="btn b-ink" href="C05-Payer.dc.html">Payer</a>
  <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">Dernières opérations</h2><a class="cap" href="C03-Historique-client.dc.html">Tout voir</a></div>
  <div class="list">
    {tx_row('credit','Achat','Aujourd’hui 14:32',28,148,href='C04-Detail-operation.dc.html',after_lbl='Après :')}
    {tx_row('pay','Paiement','Hier 19:05 · en boutique',50,120,href='C04-Detail-operation.dc.html',after_lbl='Après :')}
    {tx_row('rev','Correction','28 sept. · 72,00 → 27,00',45,170,href='C03-Historique-client.dc.html',after_lbl='Après :')}
  </div>
  <p class="cap" style="margin:0;text-align:center">Une question ? <a href="tel:+212522000000">Appeler la boutique</a></p>
</div>''')

add('C03-Historique-client.dc.html', 'Mon historique', f'''
{chead("C02-Accueil-client.dc.html","Mon historique")}
<div style="padding:0 16px 8px"><div class="seg"><a class="on" href="#">Tout</a><a href="#">Achats</a><a href="#">Paiements</a></div></div>
<div style="flex:1;overflow:hidden;background:var(--surface);border-top:1px solid var(--line)">
<div class="day"><span>Aujourd’hui</span></div>
{tx_row('credit','Achat · Pain, lait, sucre','14:32',28,148,href='C04-Detail-operation.dc.html',after_lbl='Vous devez')}
<div class="day"><span>Hier</span></div>
{tx_row('pay','Paiement · en boutique','19:05',50,120,href='C04-Detail-operation.dc.html',after_lbl='Vous devez')}
<div class="day"><span>28 sept.</span></div>
{tx_row('rev','Correction par la boutique','72,00 → 27,00 · montant erroné',45,170,after_lbl='Vous devez')}
{tx_row('credit','Achat','09:48',72,215,extra='struck' + f'<div style="margin-top:4px">{badge("neutral","Corrigé")}</div>',after_lbl='Vous devez')}
<div class="day"><span>21 sept.</span></div>
{tx_row('pay','Paiement · carte','16:02',200,143,after_lbl='Vous devez')}
</div>''')

add('C04-Detail-operation.dc.html', 'Détail de l’opération', f'''
{chead("C03-Historique-client.dc.html","Détail")}
<div class="scroll" style="gap:16px">
  <div style="text-align:center;padding:16px 0 4px;display:flex;flex-direction:column;gap:8px;align-items:center">{badge("credit","Achat","up")}{big(28, sign="+", cls="amtbig c-credit")}<p class="t2" style="margin:0">Aujourd’hui à 14:32</p></div>
  <div class="card" style="padding:4px 16px">
    <div class="kv"><span class="k">Boutique</span><span>Hanout Al Baraka</span></div>
    <div class="kv"><span class="k">Articles</span><span>Pain, lait, sucre</span></div>
    <div class="kv"><span class="k">Noté par</span><span>Ahmed</span></div>
    <div class="kv"><span class="k">Avant</span>{amt(120)}</div>
    <div class="kv"><span style="font-weight:600">Après</span>{amt(148, cls="t1")}</div>
    <div class="kv"><span class="k">Référence</span><span class="mono">K-7F3A-2Q</span></div>
  </div>
  <p class="cap" style="margin:0">{ic("shield",14)} Une opération enregistrée ne peut pas être effacée. Une correction apparaît toujours comme une nouvelle ligne.</p>
</div>
<div class="foot"><a class="btn b-ghost" href="C11-Signaler.dc.html">{ic("flag",20)}Signaler un problème</a></div>''')

add('C05-Payer.dc.html', 'Payer', f'''
{chead("C02-Accueil-client.dc.html","Payer Hanout Al Baraka")}
<div class="scroll" style="gap:12px">
  <p class="t2" style="margin:0">Vous devez <bdi class="num" dir="ltr" style="font-weight:600;color:var(--ink)">148,00 MAD</bdi></p>
  <h2 class="sec">Combien voulez-vous payer ?</h2>
  <div class="opt on"><span class="radio on"><i></i></span><span class="grow t1">Tout</span>{amt(148, cls="t1")}</div>
  <div class="opt"><span class="radio"></span><span class="grow t1">Une partie</span>{amt(100, cls="t1")}</div>
  <div class="opt"><span class="radio"></span><span class="grow t1">Une partie</span>{amt(50, cls="t1")}</div>
  <div class="opt"><span class="radio"></span><span class="grow t1">Autre montant</span><span class="cap">{ic("chev",18)}</span></div>
  <h2 class="sec" style="margin-top:8px">Comment ?</h2>
  <div class="opt on"><span class="radio on"><i></i></span>{ic("card",22)}<span class="grow t1">Carte bancaire</span></div>
  <div class="opt"><span class="radio"></span>{ic("phone",22)}<span class="grow"><span class="t1">Paiement mobile</span><span class="cap" style="display:block">[Fournisseur à confirmer]</span></span></div>
  <div class="opt"><span class="radio"></span>{ic("store",22)}<span class="grow"><span class="t1">En boutique</span><span class="cap" style="display:block">Payez au comptoir, le commerçant l’enregistre</span></span></div>
</div>
<div class="foot"><a class="btn b-ink" href="C06-Paiement-en-cours.dc.html">Payer <bdi class="num" dir="ltr">148,00 MAD</bdi></a><p class="cap" style="text-align:center;margin:0">{ic("lock",14)} Paiement sécurisé · aucun frais KREDI</p></div>''')

add('C06-Paiement-en-cours.dc.html', 'Paiement en cours', f'''
<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;gap:18px;text-align:center" role="status" aria-live="polite">
  <span style="width:80px;height:80px;border-radius:50%;border:6px solid var(--sunken);border-top-color:var(--ink)" aria-hidden="true"></span>
  <h1 class="h1">Paiement en cours…</h1>
  {big(148, cls="amtmid")}
  <p class="p">Ne fermez pas cette page. Cela prend en général moins de 30 secondes.</p>
  <div class="card" style="width:100%;padding:4px 16px;text-align:start">
    <div class="kv"><span style="display:flex;gap:8px;align-items:center">{ic("check",18,2.4,"c-pay")}Demande envoyée</span></div>
    <div class="kv"><span style="display:flex;gap:8px;align-items:center;font-weight:600">{ic("clock",18,2.2,"c-sync")}Confirmation de la banque</span></div>
    <div class="kv"><span style="display:flex;gap:8px;align-items:center;color:var(--ink3)">{ic("receipt",18)}Mise à jour de votre solde</span></div>
  </div>
</div>
<div class="foot" style="flex-direction:row"><a class="btn b-ghost" href="C08-Paiement-echoue.dc.html" style="flex:1">Voir l’échec</a><a class="btn b-ink" href="C07-Paiement-reussi.dc.html" style="flex:1">Voir la réussite</a></div>''')

add('C07-Paiement-reussi.dc.html', 'Paiement réussi', f'''
<div style="flex:1;display:flex;flex-direction:column;align-items:center;padding:88px 24px 0;gap:14px;text-align:center" role="status" aria-live="assertive">
  <span style="width:80px;height:80px;border-radius:50%;background:var(--pay-soft);color:var(--pay);display:flex;align-items:center;justify-content:center">{ic("check",40,2.6)}</span>
  <h1 class="h1">Paiement réussi</h1>
  {big(148, sign="−", cls="amtbig c-pay")}
  <div class="card" style="width:100%;padding:4px 16px;text-align:start">
    <div class="kv"><span class="k">Vous deviez</span>{amt(148)}</div>
    <div class="kv"><span style="font-weight:600">Vous devez maintenant</span>{amt(0, cls="h2")}</div>
    <div class="kv"><span class="k">Référence</span><span class="mono">P-9D2E-41</span></div>
  </div>
  <p class="cap" style="margin:0">Hanout Al Baraka a été informé. Un reçu vous a été envoyé par SMS.</p>
</div>
<div class="foot"><a class="btn b-ink" href="C02-Accueil-client.dc.html">Retour à mon compte</a><a class="btn b-ghost" href="#">{ic("download",20)}Télécharger le reçu</a></div>''')

add('C08-Paiement-echoue.dc.html', 'Paiement non abouti', f'''
<div style="flex:1;display:flex;flex-direction:column;align-items:center;padding:88px 24px 0;gap:14px;text-align:center" role="alert">
  <span style="width:80px;height:80px;border-radius:50%;background:var(--err-soft);color:var(--err);display:flex;align-items:center;justify-content:center">{ic("x",40,2.6)}</span>
  <h1 class="h1">Le paiement n’a pas abouti</h1>
  <p class="p" style="color:var(--ink)">Aucun argent n’a été pris. Votre solde n’a pas changé.</p>
  <div class="card" style="width:100%;padding:4px 16px;text-align:start"><div class="kv"><span class="k">Vous devez toujours</span>{amt(148, cls="h2")}</div></div>
  <p class="t2" style="margin:0">Raison : la banque a refusé la carte. Essayez une autre carte ou payez en boutique.</p>
</div>
<div class="foot"><a class="btn b-ink" href="C05-Payer.dc.html">Réessayer</a><a class="btn b-ghost" href="C02-Accueil-client.dc.html">Annuler</a></div>''')

add('C09-Mon-QR.dc.html', 'Mon QR', f'''
{chead("C02-Accueil-client.dc.html","Mon code QR")}
<div class="scroll" style="align-items:center;gap:18px;text-align:center;padding-top:24px">
  <div class="card" style="padding:20px">{qr_svg(240)}</div>
  <div><div class="h2">Hassan Benali</div><div class="cap">Client de Hanout Al Baraka</div></div>
  <p class="p">Montrez ce code au commerçant : il trouve votre compte sans chercher.</p>
  <div class="card pad" style="width:100%;display:flex;gap:10px;text-align:start">{ic("shield",22,2,"c-pay")}<span class="t2" style="color:var(--ink)">Ce code ne contient ni votre solde, ni votre numéro. Il change automatiquement.</span></div>
</div>''')

add('C11-Signaler.dc.html', 'Signaler un problème', f'''
{chead("C04-Detail-operation.dc.html","Détail")}
<div class="scroll" style="opacity:.4"><div style="text-align:center;padding-top:16px">{big(28, sign="+", cls="amtbig c-credit")}</div></div>
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sp">
  <div class="grab"></div>
  <div><h2 class="h2" id="sp">Signaler un problème</h2><p class="t2" style="margin:4px 0 0">Achat de <bdi class="num" dir="ltr">28,00 MAD</bdi> · aujourd’hui 14:32</p></div>
  <div style="display:flex;flex-direction:column;gap:8px">
    <div class="opt"><span class="radio"></span><span class="grow">Je n’ai pas fait cet achat</span></div>
    <div class="opt on"><span class="radio on"><i></i></span><span class="grow">Le montant n’est pas bon</span></div>
    <div class="opt"><span class="radio"></span><span class="grow">J’ai payé, ce n’est pas compté</span></div>
  </div>
  <div><label class="lbl" for="cm">Expliquez en quelques mots <span class="cap" style="font-weight:400">(optionnel)</span></label><div class="field" style="min-height:80px;align-items:flex-start;padding-top:12px"><input id="cm" value="C’était 18 dirhams, pas 28"></div></div>
  <p class="cap" style="margin:0">Le commerçant reçoit votre message. L’opération est marquée « Contestée » jusqu’à sa réponse.</p>
  <a class="btn b-ink" href="C04-Detail-operation.dc.html">Envoyer au commerçant</a>
</section>''')

# ---------------- Arabic RTL ----------------
AR = {}
def addar(name, title, body):
    AR[name] = (title, body, {'lang':'ar','rtl':True})

def ar_cust(ini, name, sub, v, b=''):
    return cust_row(ini, name, sub, v, b, href='#', cur='درهم')

addar('A01-AR-Accueil.dc.html', 'الرئيسية', f'''
<header class="top" style="padding-inline-start:16px"><div class="grow"><div class="cap">مرحبا أحمد</div><h1 style="padding:0">حانوت البركة</h1></div><a class="ib" href="#" aria-label="كلشي متزامن"><span class="c-pay">{ic("cloud",24)}</span></a><a class="ib" href="#" aria-label="الإشعارات">{ic("bell",24)}</a></header>
<div class="scroll" style="gap:14px">
  <div class="card pad" style="display:flex;flex-direction:column;gap:6px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="t2" style="font-weight:600;color:var(--ink)">الكريدي اللي عند الناس</span><span class="cap" style="display:flex;align-items:center;gap:2px">18 زبون {ic("chev",16)}</span></div>{big(4850, cur="درهم")}</div>
  <div class="card" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr))">
    <div style="padding:12px 14px;border-inline-end:1px solid var(--line)"><div class="cap">مبيعات اليوم</div><div class="t1 num">2 450,00</div></div>
    <div style="padding:12px 14px;border-inline-end:1px solid var(--line)"><div class="cap">كريدي اليوم</div><bdi class="t1 num c-credit" dir="ltr">+200,00</bdi></div>
    <div style="padding:12px 14px"><div class="cap">تخلّص</div><div class="t1 num c-pay">400,00</div></div>
  </div>
  <div class="foot2"><a class="btn b-credit" href="A02-AR-Vente.dc.html">{ic("up",22,2.4)}كريدي</a><a class="btn b-pay" href="#">{ic("down",22,2.4)}خلاص</a></div>
  <h2 class="sec">خاصهم متابعة</h2>
  <div class="list">{ar_cust('م','مصطفى التازي','ما خلّص والو هادي 32 يوم',620,badge('err','متأخر','clock'))}{ar_cust('ن','نعيمة برادة','472 من 500',472,badge('warn','قريب من الحد','alert'))}</div>
  <h2 class="sec">آخر العمليات</h2>
  <div class="list">{tx_row('credit','حسن بنعلي','قبل 4 دقايق · أحمد',28,cur='درهم')}{tx_row('pay','فاطمة الزهراء الإدريسي','قبل 25 دقيقة',100,cur='درهم')}</div>
</div>
{nav(0,'ar')}''')

addar('A02-AR-Vente.dc.html', 'بيع جديد', f'''
{top("بيع جديد", "A01-AR-Accueil.dc.html", lang="ar")}
<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:0 16px">
  <p class="cap num" dir="ltr" style="margin:0">12,00 + 8,50 + 7,50</p>
  {big(28, cur="درهم")}
  <span class="chip" style="margin-top:12px">{ic("tag",18)}زيد ملاحظة ولا السلعة</span>
  <div class="chips" style="justify-content:center"><span class="chip">خبز</span><span class="chip">حليب</span><span class="chip">سكر</span><span class="chip">زيت</span><span class="chip">أتاي</span></div>
</div>
{keypad('ar')}
<div class="foot" style="padding-top:8px"><div class="foot2"><a class="btn b-ghost" href="#" style="flex:1">{ic("cash",22)}كاش</a><a class="btn b-credit" href="A03-AR-Confirmer.dc.html" style="flex:1.4">بالكريدي {ic("chev",20,2.4)}</a></div></div>''')

addar('A03-AR-Confirmer.dc.html', 'تأكيد الكريدي', f'''
{top("كريدي 28,00 درهم · لمن؟", "A02-AR-Vente.dc.html", lang="ar")}
<div class="scroll"><div class="field">{ic("search",22)}<input aria-label="قلب على زبون" placeholder="السمية ولا رقم التيليفون"></div></div>
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="art">
  <div class="grab"></div>
  <div style="display:flex;align-items:center;gap:12px"><span class="av lg">ح</span><div class="grow"><h2 class="h2" id="art">حسن بنعلي</h2><bdi class="cap num" dir="ltr">06 61 98 22 14</bdi></div>{badge("credit","شرا بالكريدي","up")}</div>
  <div style="text-align:center">{big(28, sign="+", cur="درهم", cls="amtbig c-credit")}<p class="cap" style="margin:4px 0 0">خبز، حليب، سكر</p></div>
  <div>
    <div class="kv"><span class="k">الباقي عليه دابا</span>{amt(120, "درهم", "t1")}</div>
    <div class="kv"><span class="k">هاد الكريدي</span>{amt(28, "درهم", "t1 c-credit", "+")}</div>
    <div class="kv" style="border-bottom:0"><span style="font-weight:600">الباقي عليه من بعد</span>{amt(148, "درهم", "h2")}</div>
  </div>
  {limit_bar(148,500,'ar')}
  <a class="btn b-credit" href="A04-AR-Client.dc.html">أكّد الكريدي · <bdi class="num" dir="ltr">28,00 درهم</bdi></a>
  <a class="btn b-text" href="A02-AR-Vente.dc.html">بدّل المبلغ</a>
</section>''')

addar('A04-AR-Client.dc.html', 'حسابي', f'''
<header class="top" style="padding-inline-start:16px"><div class="grow"><div class="cap">مرحبا حسن</div><h1 style="padding:0;font-size:18px">حانوت البركة</h1></div><a class="ib" href="#" aria-label="الكود ديالي">{ic("qr",24)}</a></header>
<div class="scroll" style="gap:14px">
  <div class="card pad" style="display:flex;flex-direction:column;gap:10px"><span class="t2" style="font-weight:600;color:var(--ink)">الباقي عليك</span>{big(148, cur="درهم")}{limit_bar(148,500,'ar')}<p class="cap" style="margin:0">تحدّث اليوم مع 14:32</p></div>
  <a class="btn b-ink" href="#">خلّص</a>
  <h2 class="sec">آخر العمليات</h2>
  <div class="list">{tx_row('credit','شرا','اليوم 14:32',28,148,cur='درهم',after_lbl='من بعد:')}{tx_row('pay','خلاص','البارح 19:05 · فالحانوت',50,120,cur='درهم',after_lbl='من بعد:')}{tx_row('credit','شرا','28 شتنبر',27,170,cur='درهم',after_lbl='من بعد:')}</div>
</div>''')

# ---------------- System states ----------------
SY = {}
def adds(name, title, body):
    SY[name] = (title, body, {})

adds('S01-Carnet-vide.dc.html', 'Carnet vide', f'''
<header class="top" style="padding-inline-start:16px"><div class="grow"><div class="cap">Bienvenue Ahmed</div><h1 style="padding:0">Hanout Al Baraka</h1></div></header>
<div class="scroll" style="justify-content:center;align-items:center;text-align:center;gap:14px">
  <span class="ic-c bg-neutral" style="width:72px;height:72px;border-radius:18px">{ic("book",36)}</span>
  <h1 class="h2">Votre carnet est prêt</h1>
  <p class="p" style="max-width:300px">Ajoutez votre premier client pour noter ce qu’il vous doit. Cela prend 10 secondes.</p>
  <a class="btn b-ink" href="M11-Nouveau-client.dc.html" style="max-width:300px">{ic("userplus",22)}Ajouter un client</a>
  <a class="btn b-text" href="#" style="max-width:300px">Recopier mon carnet papier</a>
</div>
{nav(0)}''')

adds('S02-Chargement.dc.html', 'Chargement', f'''
{top("", "M13-Carnet.dc.html")}
<div class="scroll" aria-busy="true" aria-label="Chargement du compte">
  <div style="display:flex;gap:12px;align-items:center"><span class="skel" style="width:56px;height:56px;border-radius:50%"></span><div style="flex:1;display:flex;flex-direction:column;gap:8px"><span class="skel" style="height:20px;width:60%"></span><span class="skel" style="height:14px;width:40%"></span></div></div>
  <div class="card pad" style="display:flex;flex-direction:column;gap:12px"><span class="skel" style="height:16px;width:40%"></span><span class="skel" style="height:44px;width:70%"></span><span class="skel" style="height:8px;width:100%"></span></div>
  <div class="foot2"><span class="btn b-dis" aria-disabled="true">Crédit</span><span class="btn b-dis" aria-disabled="true">Paiement</span></div>
  <div class="list">{''.join('<div class="row"><span class="skel" style="width:40px;height:40px;border-radius:10px"></span><div style="flex:1;display:flex;flex-direction:column;gap:6px"><span class="skel" style="height:14px;width:50%"></span><span class="skel" style="height:12px;width:30%"></span></div><span class="skel" style="height:16px;width:60px"></span></div>' for _ in range(4))}</div>
</div>''')

adds('S03-Acces-refuse.dc.html', 'Accès refusé', f'''
{top("Historique · Hassan", "M17-Historique.dc.html")}
<div style="flex:1;background:var(--surface)"></div>
<div class="scrim" aria-hidden="true"></div>
<section class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="ar">
  <div class="grab"></div>
  <span class="ic-c bg-neutral">{ic("lock",22)}</span>
  <h2 class="h2" id="ar">Seul le propriétaire peut corriger</h2>
  <p class="t2" style="margin:0">Demandez à Ahmed de valider. Il reçoit la demande sur son téléphone avec le montant et la raison.</p>
  <a class="btn b-ink" href="#">Demander à Ahmed</a><a class="btn b-ghost" href="M17-Historique.dc.html">Fermer</a>
</section>''')

adds('S04-Session-expiree.dc.html', 'Session expirée', f'''
<div class="scroll" style="justify-content:center;align-items:center;text-align:center;gap:14px">
  <span class="ic-c bg-neutral" style="width:72px;height:72px;border-radius:18px">{ic("lock",34)}</span>
  <h1 class="h2">Reconnectez-vous</h1>
  <p class="p" style="max-width:300px">Pour protéger votre carnet, la session se ferme après 30 jours ou sur un nouvel appareil.</p>
  <div class="card pad" style="display:flex;gap:10px;text-align:start">{ic("shield",22,2,"c-pay")}<span class="t2" style="color:var(--ink)">Vos 3 opérations non envoyées sont gardées sur ce téléphone.</span></div>
  <a class="btn b-ink" href="M02-Telephone.dc.html">Recevoir un code SMS</a>
</div>''')

adds('S05-Compte-suspendu.dc.html', 'Compte suspendu', f'''
<div class="scroll" style="justify-content:center;align-items:center;text-align:center;gap:14px">
  <span class="ic-c bg-warn" style="width:72px;height:72px;border-radius:18px">{ic("pause",34)}</span>
  <h1 class="h2">Votre compte est en pause</h1>
  <p class="p" style="max-width:310px">Vous ne pouvez plus ajouter de crédit pour l’instant. Vos clients et leurs soldes sont conservés et restent consultables.</p>
  <a class="btn b-ink" href="#">{ic("msg",20)}Contacter le support</a><a class="btn b-ghost" href="#">Voir mon carnet (lecture seule)</a>
</div>''')

adds('S06-Notifications.dc.html', 'Notifications', f'''
{top("Notifications", "M05-Accueil.dc.html")}
<div class="list" style="margin:0 16px">
  <div class="row" style="align-items:flex-start"><span class="ic-c bg-pay">{ic("card",20)}</span><div class="grow"><div class="t1">Salma a payé en ligne</div><div class="t2"><bdi class="num" dir="ltr">300,00 MAD</bdi> · il lui reste <bdi class="num" dir="ltr">265,00 MAD</bdi></div><div class="cap">12:15</div></div></div>
  <div class="row" style="align-items:flex-start"><span class="ic-c bg-warn">{ic("flag",20)}</span><div class="grow"><div class="t1">Hassan conteste un achat</div><div class="t2">« C’était 18 dirhams, pas 28 »</div><div class="cap">14:50</div><div class="foot2" style="margin-top:8px"><a class="btn b-ink sm" href="M18-Corriger.dc.html">Corriger</a><a class="btn b-ghost sm" href="#">Répondre</a></div></div></div>
  <div class="row" style="align-items:flex-start"><span class="ic-c bg-err">{ic("clock",20)}</span><div class="grow"><div class="t1">3 clients sont en retard</div><div class="t2">Total <bdi class="num" dir="ltr">1 240,00 MAD</bdi></div><div class="cap">Ce matin</div></div></div>
  <div class="row" style="align-items:flex-start"><span class="ic-c bg-neutral">{ic("msg",20)}</span><div class="grow"><div class="t1">SMS non remis à Youssef</div><div class="t2">Le crédit est bien enregistré. Vérifiez son numéro.</div><div class="cap">Hier</div></div></div>
</div>''')

adds('S07-Erreur.dc.html', 'Erreur de chargement', f'''
{top("Carnet")}
<div class="scroll" style="justify-content:center;align-items:center;text-align:center;gap:14px">
  <span class="ic-c bg-err" style="width:72px;height:72px;border-radius:18px">{ic("alert",34)}</span>
  <h1 class="h2">Le carnet n’a pas pu s’afficher</h1>
  <p class="p" style="max-width:300px">Aucune donnée n’est perdue. Vérifiez la connexion puis réessayez.</p>
  <a class="btn b-ink" href="M13-Carnet.dc.html" style="max-width:300px">{ic("refresh",20)}Réessayer</a>
  <p class="cap">Code d’aide : E-CAR-504</p>
</div>
{nav(1)}''')
