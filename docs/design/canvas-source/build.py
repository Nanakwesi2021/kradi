import json, os, datetime, re
from gen_lib import page
from gen_merchant import S
from gen_customer import C, AR, SY
from gen_boards import B

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'canvas')
os.makedirs(os.path.join(ROOT, 'project'), exist_ok=True)

ALL = {}
ALL.update(S); ALL.update(C); ALL.update(AR); ALL.update(SY); ALL.update(B)
phones = [k for k in ALL if k not in B]
title, body, kw = B['Main.dc.html']
B['Main.dc.html'] = (title, body.replace('<div class="h2">49</div>', f'<div class="h2">{len(phones)}</div>'), kw)
ALL.update(B)

PAGES = [
 {'id': 'systeme', 'name': '1 · Stratégie & système'},
 {'id': 'marchand', 'name': '2 · Marchand'},
 {'id': 'client', 'name': '3 · Client'},
 {'id': 'etats', 'name': '4 · Arabe RTL & états'},
]
LAYOUT = {
 'systeme': [('Vue d’ensemble', ['Main.dc.html', 'IA-Navigation.dc.html']),
             ('Structure & système', ['Wireframes.dc.html', 'Design-System.dc.html', 'Messages.dc.html'])],
 'marchand': [('Inscription', ['M01-Bienvenue.dc.html','M02-Telephone.dc.html','M03-Code.dc.html','M04-Boutique.dc.html','S01-Carnet-vide.dc.html']),
              ('Noter un crédit', ['M05-Accueil.dc.html','M06-Vente-montant.dc.html','M07-Choisir-client.dc.html','M08-Confirmer-credit.dc.html','M09-Succes-credit.dc.html','M10-Limite-depassee.dc.html','M09b-Succes-comptant.dc.html','M28-Scanner.dc.html']),
              ('Clients, paiements, corrections', ['M13-Carnet.dc.html','M11-Nouveau-client.dc.html','M12-Doublon.dc.html','M14-Client.dc.html','M15-Paiement-montant.dc.html','M16-Succes-paiement.dc.html','M17-Historique.dc.html','M18-Corriger.dc.html']),
              ('Activité, rapports, réglages', ['M19-Activite.dc.html','M20-Plus.dc.html','M21-Rapports.dc.html','M22-Equipe.dc.html','M23-Regles-credit.dc.html']),
              ('Hors ligne & synchronisation', ['M24-Hors-ligne-accueil.dc.html','M24b-Hors-ligne-succes.dc.html','M25-Synchro.dc.html'])],
 'client': [('Voir son compte', ['C01-Acces-client.dc.html','C02-Accueil-client.dc.html','C03-Historique-client.dc.html','C04-Detail-operation.dc.html','C11-Signaler.dc.html']),
            ('Payer', ['C05-Payer.dc.html','C06-Paiement-en-cours.dc.html','C07-Paiement-reussi.dc.html','C08-Paiement-echoue.dc.html','C09-Mon-QR.dc.html'])],
 'etats': [('Arabe · RTL', ['A01-AR-Accueil.dc.html','A02-AR-Vente.dc.html','A03-AR-Confirmer.dc.html','A04-AR-Client.dc.html']),
           ('États système', ['S02-Chargement.dc.html','S07-Erreur.dc.html','S03-Acces-refuse.dc.html','S04-Session-expiree.dc.html','S05-Compte-suspendu.dc.html','S06-Notifications.dc.html'])],
}

placed = [n for rows in LAYOUT.values() for _, names in rows for n in names]
assert sorted(placed) == sorted(ALL), (set(ALL) - set(placed), set(placed) - set(ALL))

boards, order, notes = {}, [], {}
for pid, rows in LAYOUT.items():
    y = 0
    for ri, (rtitle, names) in enumerate(rows):
        x = 0; rowh = 0
        for n in names:
            t, _, kw = ALL[n]
            w = kw.get('w', 390); h = kw.get('h', 844)
            e = {'x': x, 'y': y, 'w': w, 'h': h, 'title': t, 'page': pid}
            if n not in B or n == 'Main.dc.html':
                e['is_interactive'] = True
            boards[n] = e; order.append(n)
            x += w + 80; rowh = max(rowh, h)
        notes[f'{pid}-r{ri}'] = {'x': 0, 'y': y - 260, 'text': rtitle, 'kind': 'title1', 'maxW': x - 80, 'page': pid}
        y += rowh + 120 + 260

canvas = {
 'v': 3,
 'createdOnFiles': {'v': 1, 'at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')},
 'title': 'KREDI Morocco — Phase 1 UI',
 'launch': {'view': 'canvas', 'page': 'systeme'},
 'pages': PAGES, 'boards': boards, 'order': order, 'notes': notes, 'designSystems': [],
}
with open(os.path.join(ROOT, 'project', 'canvas.json'), 'w') as f:
    json.dump(canvas, f, ensure_ascii=False, indent=1)

for n, (t, body, kw) in ALL.items():
    html = page(t, body, w=kw.get('w', 390), h=kw.get('h', 844), lang=kw.get('lang', 'fr'),
                rtl=kw.get('rtl', False), root_cls=kw.get('root_cls', 'ph'))
    # sanity: unresolved python braces / template holes
    assert '{{' not in html.split('<script type="text/x-dc"')[0], n
    with open(os.path.join(ROOT, 'project', n), 'w') as f:
        f.write(html)

# link check
names = set(ALL)
bad = []
for n in names:
    src = open(os.path.join(ROOT, 'project', n)).read()
    for h in re.findall(r'href="([^"#:][^"]*)"', src):
        if h.endswith('.dc.html') and h not in names:
            bad.append((n, h))
print('boards', len(ALL), 'phones', len(phones), 'broken links', bad)
print(json.dumps({f'project/{n}': f'project/{n}' for n in ALL if n != 'Main.dc.html'}))
