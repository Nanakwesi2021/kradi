# KREDI Morocco — Phase 1 UX Specification

Version 1.0 · 4 October 2026 · Status: **design proposal, awaiting approval** (not yet approved for engineering)

Companion artefacts:

- **High-fidelity canvas + clickable prototype** (Claude Design): https://claude.ai/artifact/Y1HDEzfH14SVGYTWYww4bH — 49 phone screens, wireframes, IA, design system board, message templates. Private until shared from the page's Share menu.
- **Design tokens**: [tokens.json](tokens.json)
- **Product baseline**: [../../KREDI_Morocco_Claude_Master_Spec.md](../../KREDI_Morocco_Claude_Master_Spec.md)

Method: design intelligence from the *UI UX Pro Max* skill (design-system generator, UX guideline search, colour/typography databases), desk research on Moroccan and international products, and Claude Design for the screens. Where a tool recommendation was rejected, the reason is recorded in §14.

---

## 0. Repository audit (Step 1)

| Item | Finding |
|---|---|
| Files present | `KREDI_Morocco_Claude_Master_Spec.md` (1,470 lines) and an empty `.claude/` folder |
| Git | Not a git repository |
| Application code, UI, routes, components | **None** |
| Database schema, auth, payments, notifications, tests | **None** (only described in the master spec) |
| Existing design assets | None |

**Conclusion:** nothing to retain, change or replace. Phase 1 starts from a blank slate, constrained by the master spec. Two spec items were challenged on UX evidence and are recorded as design decisions rather than silently changed: the 7-item merchant navigation (spec §9.1) and the 5-item customer navigation (spec §9.2). See D-02 and D-03.

---

## 1. Design research report

### 1.1 Research plan

| Question | Method | Evidence level |
|---|---|---|
| Which Moroccan products already digitise the *carnet*? | Web search, product sites, app-store listings | Verified on public pages, Oct 2026 |
| How do they handle credit entry, reminders, offline, language? | Product pages and feature lists | Verified where quoted; otherwise marked *unverified* |
| What patterns do international POS, payment and neobank apps use? | Product knowledge of well-documented public patterns | Pattern-level only, marked *not re-verified this session* |
| What do real users need? | Not done: **no field research yet** | Gap. See Open Question Q-01 |

> **Honesty note.** No hands-on testing of competitor apps was possible (no Moroccan phone number, no merchant accounts). All competitor findings come from public pages. Nothing below claims behaviour that was not observed on those pages.

### 1.2 Moroccan market: verified findings

| Product | What was verified | Source |
|---|---|---|
| **Lhanout** (Lhanout Digital, Tinejdad, founded 2024) | Grocery/convenience-store management: till, stock, customers and **customer credit**, a **customer portal reachable by QR code or NFC**, promotions, suppliers, loyalty, reports. Web, Android, iOS. From 75 MAD/month (Standard, Clé en Main, Premium plans). French and Arabic. | lhanout.ma (page metadata) |
| **Karny** | "Le carnet de crédit sur téléphone". Records credit and payments, **WhatsApp/SMS reminders**, cloud backup, recovery by phone number. "100% gratuite". Android only. French and Arabic toggle. No customer-facing view mentioned. | karny.ma/fr |
| **Hanout OS** | Stock, customers, credit (labelled **دين**), daily sales. "Conçu pour le téléphone, gros boutons, simple". "Suivez les dettes, marquez payé en un tap". Free MVP. French UI observed. | gethanout.store |
| **iGoodar** | Desktop POS with customer credit ("dine") and **statement printing**. "100% offline". 3,000 MAD one-time (Pro Offline); free basic version. 3-day onboarding with training. French. | igoodar.com |
| **Caissa** | Odoo-based multi-sector POS (24+ business types). 149 MAD/month + 8,000 MAD setup. Offline mode, French/Arabic, WhatsApp integration, multi-location. Not hanout-specific. | caissa.ma/blog |
| **HanoutPro** | Listed on Google Play as a POS app for Moroccan businesses. Feature details could not be read. | Google Play listing (partial) |
| **HANOT+** | Student/demo project on GitHub (3 commits). Not a market competitor. Shows the same "replace the karnet" idea. | github.com/salouaulk3/Hanout-Plus |

**Unverified (named in the brief, not found):**

- **LaCridi**: no product with this name could be found. Searches returned unrelated apps ("Cridi", "Kridi"). *Unverified.* Please share a link if it exists.
- **Lehri Pro**: Lehri.ma exists as a grocery e-commerce/delivery site. No merchant product called "Lehri Pro" could be found. *Unverified.*

### 1.3 International interaction patterns (pattern-level, not re-verified this session)

| Product | Pattern relevant to KREDI | Borrow / avoid |
|---|---|---|
| **Khatabook** (India, closest analogue; verified via public pages) | Customer-centric ledger: open customer → "You gave / You got". SMS/WhatsApp reminders with a payment link. | **Borrow** the two-verb model and reminder with link. **Avoid** the accounting labels "gave/got", which are ambiguous about direction. |
| **Square POS** | Amount-first keypad; tender choice comes *after* the amount. | **Borrow** amount-first. |
| **SumUp** | Big keypad, single green charge button, "+" key to add items. | **Borrow** the "+" running total. |
| **Shopify POS / Lightspeed / Toast** | Product grid, catalogue-first checkout. | **Reject** for MVP. A hanout has no catalogue and the brief excludes inventory. |
| **Stripe** | Every money event has an immutable ID, status and timeline. | **Borrow** reference IDs and explicit statuses. |
| **Revolut / Monzo** | Balance as hero; transaction list grouped by day; instant push after every money event. | **Borrow** the hero balance and day grouping. **Avoid** feature-dense home screens. |
| **PayPal** | Explicit "Payment sent / received" receipts with status. | **Borrow** the receipt format. |
| **Klarna / Affirm** | Remaining balance and "pay now / pay part" options; gentle reminders. | **Borrow** preset partial-payment amounts. **Avoid** BNPL urgency and countdown language. |
| **WhatsApp Business** | Quick replies; the channel Moroccan users already trust. | **Borrow** WhatsApp as a reminder channel (provider TBD). |
| **Google Wallet** | Pass/QR that refreshes and carries no sensitive data. | **Borrow** a rotating opaque customer QR. |

### 1.4 Competitive UX comparison matrix

Legend: ✓ verified on public page · ✗ verified absent or not offered · ? not verifiable from public sources

| Dimension | Lhanout | Karny | Hanout OS | iGoodar | Caissa | Khatabook | **KREDI target** |
|---|---|---|---|---|---|---|---|
| Hanout / carnet focus | ✓ (inside a full POS) | ✓ pure carnet | ✓ | partial (POS + dine) | ✗ generic POS | ✓ pure ledger | ✓ pure carnet + cash sale |
| Onboarding effort | ? (paid plans, "clé en main") | ? | "Commencer gratuitement" | 3-day setup + training | Integrator setup (8,000 MAD) | Phone + OTP | Phone, OTP, 1 screen (≈60 s) |
| Mobile-first | ✓ web/Android/iOS | ✓ Android | ✓ "gros boutons" | ✗ desktop | partial | ✓ | ✓ PWA, one-handed |
| Credit entry speed | ? | "en quelques clics" | "un tap" to mark paid | 3 clicks (POS checkout) | ? | ~4 taps | 4 taps + digits |
| Payment entry | ? | ✓ | ✓ one tap mark-paid | ✓ | ✓ | ✓ | ✓ partial / full presets |
| Customer-facing view | ✓ portal (QR/NFC) | ✗ not mentioned | ? | printed statement | ? | SMS link | ✓ web account, no install |
| Reminders | ? | ✓ WhatsApp/SMS | ? | ✗ | WhatsApp integration | ✓ SMS/WhatsApp + pay link | ✓ SMS/WhatsApp, gentle copy |
| QR | ✓ customer portal | ? | ? | ? | ? | ✓ payment QR | ✓ customer ID QR, opaque |
| Offline | ? | ? (cloud backup) | ? | ✓ 100% offline | ✓ offline mode | ? | ✓ queue + visible sync |
| Arabic / RTL | ✓ fr, ar | ✓ toggle | ? (FR seen) | ✗ FR | ✓ FR/AR | n/a | ✓ full RTL + Darija-friendly copy |
| Correction / audit trail | ? | ? | ? | ? | Odoo audit | ? | ✓ reversal visible to both sides |
| Dispute by customer | ? | ✗ | ? | ✗ | ? | ? | ✓ "Signaler un problème" |
| Price | from 75 MAD/mo | free | free MVP | 3,000 MAD once | 149 MAD/mo + setup | free core | TBD (Q-10) |

### 1.5 Per-competitor analysis

| Product | Does well | Creates friction | Borrow | Avoid | KREDI opportunity |
|---|---|---|---|---|---|
| Lhanout | Customer portal via QR/NFC, local, FR/AR | Breadth (stock, promos, suppliers, loyalty) means more to learn; subscription from day one | Customer self-view | Becoming a full POS | Same transparency, much less to learn |
| Karny | Pure carnet, free, WhatsApp reminders | Android only; no customer self-view advertised; offline not stated | Reminder via the channel people use | Merchant-only visibility | Two-sided ledger: the customer sees the same record |
| Hanout OS | Explicit "big buttons, simple" positioning; Darija term دين | Early MVP; FR-only observed | Big targets, one-tap actions | The word دين (debt) in customer-facing copy (stigmatising) | Use الكريدي / الباقي عليك ("what remains on you") |
| iGoodar | True offline; printed statements | Desktop, 3-day setup, French only | Offline as a first-class promise; printable relevé | Training-dependent onboarding | Offline on the phone the merchant already owns |
| Caissa | Feature depth, local support, DGI compliance | Integrator model, setup fee, generic POS | Local WhatsApp support | Enterprise complexity | Zero setup |
| Khatabook | Proven at massive scale; reminder with pay link | "Gave/got" wording confuses direction; ad and upsell density | Customer-first ledger, reminder + link | Ambiguous verbs, cluttered home | Direction made obvious by colour + arrow + sign + word |

### 1.6 Best UX patterns to adopt

1. **Amount-first keypad, then tender** (Square/SumUp). It matches the shop gesture: total first, then "mets-le sur mon compte".
2. **"+" running total on the keypad** (SumUp). It replaces mental arithmetic and the paper margin sum.
3. **Recent customers first in the picker.** Neighbourhood credit is concentrated on a few regulars.
4. **Confirmation that shows previous → new balance** (brief §10). It is the notebook line the merchant would write.
5. **One canonical direction code**: credit = terra-cotta + ↗ + "+"; payment = green + ↙ + "−". Never colour alone.
6. **Reminder with a link** (Khatabook). The link opens a verified view, not a raw amount in a URL.
7. **Customer web view without app install** (Lhanout portal pattern). No download barrier.
8. **Immutable ledger shown honestly** (Stripe). Corrections appear as a new line and the original stays visible, struck through.
9. **Day-grouped history with balance-after on each line** (neobanks + paper carnet).
10. **Visible but quiet offline state** (iGoodar promise, neobank banner pattern).

### 1.7 UX patterns to reject

| Pattern | Why rejected |
|---|---|
| Catalogue/product grid checkout | Hanouts sell hundreds of unlabelled SKUs. Typing a total is faster. Inventory is out of scope. |
| Analytics-first dashboard | The brief asks "who owes me". Charts move to Reports (P1). |
| 7-tab navigation | More than 5 bottom-nav items fails thumb reach and recall (UI UX Pro Max *bottom-nav-limit*). |
| "Debit/credit", "gave/got", "solde débiteur" | Accounting jargon. Direction must be readable by a non-accountant. |
| Hard-delete or edit of a posted transaction | Breaks trust and spec §11.1. |
| Aggressive collection copy ("dette", "retard") sent to customers | Damages the neighbourhood relationship the product depends on. |
| App-store install for customers | High drop-off. A web link + OTP is enough. |
| Free-text amount fields with the OS keyboard | Wrong keyboard, tiny target, decimal ambiguity. |
| Modal "Are you sure?" on every credit | Slows the 50×/day action. The confirmation sheet already *is* the check. |
| Glassmorphism, gradients, illustrations | Brief §21; also hurt outdoor legibility. |

### 1.8 UX benchmark scorecard

Scores for competitors are **desk-research estimates from public pages, not hands-on tests**. KREDI scores are **design targets** to be validated in pilot usability tests (Q-01). "?" means there was not enough public evidence to score.

| Category | Lhanout | Karny | Hanout OS | iGoodar | Caissa | Khatabook | **KREDI target** |
|---|---|---|---|---|---|---|---|
| Onboarding | 3 | 4 | 4 | 2 | 2 | 4 | **5** |
| Speed (common task) | ? | 4 | 4 | 3 | 3 | 4 | **5** |
| Transaction entry | ? | 4 | 4 | 3 | 3 | 4 | **5** |
| Credit management | 4 | 4 | 3 | 3 | 3 | 4 | **4** |
| Payment experience | ? | 3 | 3 | 3 | 4 | 4 | **4** |
| Customer transparency | 4 | 2 | ? | 2 | ? | 3 | **5** |
| Mobile UX | 4 | 4 | 4 | 1 | 3 | 4 | **5** |
| Offline UX | ? | ? | ? | 5 | 4 | ? | **4** |
| Accessibility | ? | ? | ? | ? | ? | 3 | **4** |
| Localisation (FR/AR/RTL) | 4 | 3 | 2 | 2 | 4 | n/a | **5** |
| Trust (audit, receipts) | ? | 3 | ? | 3 | 4 | 3 | **5** |
| Navigation | ? | ? | ? | 3 | 2 | 3 | **5** |
| Error recovery | ? | ? | ? | ? | ? | 3 | **4** |

**Where KREDI should outperform:** (1) customer transparency, since the customer sees the same immutable line the merchant wrote, including corrections and a dispute path; (2) speed of the single most frequent task; (3) real Arabic RTL with Darija-friendly wording, not translated French; (4) visible, self-healing offline sync. Offline is deliberately scored 4, not 5, because iGoodar's desktop app works fully offline indefinitely, and KREDI's offline scope is still undecided (Q-07).

---

## 2. Product UX strategy

**One sentence:** KREDI is the paper carnet, plus three things paper cannot do: it adds up, it tells the customer, and it never loses a page.

**Strategic choices:**

1. **Optimise for one gesture.** *Noter un crédit* is the action performed dozens of times a day. Every other screen yields to it: central nav button, big terra-cotta button on Home, keypad that opens instantly.
2. **Two verbs, two colours.** Merchants think in "il m'a pris" and "il m'a payé". The UI has exactly two money verbs, **Crédit** and **Paiement**, each with a fixed colour, arrow and sign throughout.
3. **The balance is the confirmation.** Every money screen shows *before → after*. The merchant never wonders whether it worked (Principle 7).
4. **Two-sided ledger.** The customer sees the same line, by SMS and in a web view, without installing an app. This replaces the moment where the customer leans over the counter to read the notebook.
5. **Honest corrections.** Nothing is erased. A mistake becomes a visible correction line with a reason, on both sides. This is the trust advantage over paper.
6. **Offline is normal.** The app records first and sends later. The merchant does nothing; the UI shows *En attente* and later confirms.
7. **Darija-aware Arabic.** The copy uses the words the shop uses: الكريدي, خلاص, الباقي عليك. These are not MSA calques.

Why this beats the benchmark: competitors are either broad POS products (Lhanout, Caissa, iGoodar), where credit is one module among many, or merchant-only ledgers (Karny, Hanout OS), where the customer sees nothing. KREDI is narrow *and* two-sided.

---

## 3. Personas

| | Ahmed, 43: shop owner | Hassan, 34: customer | Karim, 22: shop staff | Mme Berrada, 51: multi-shop owner |
|---|---|---|---|---|
| Context | Hanout in Hay Mohammadi, Casablanca. Opens 7:00–23:00. ~60 credit customers, ~25 credit entries/day. | Lives two streets away; buys bread, milk, tea, oil on credit; pays at month end or on payday. | Ahmed's nephew; runs the counter evenings and weekends. | Owns 3 hanouts in Rabat; visits each weekly. |
| Devices | Mid-range Android, cracked screen protector, often one-handed while serving. | Android, WhatsApp all day, prepaid data. | Newer Android; fast typist. | iPhone + family laptop. |
| Language | Darija spoken, reads Arabic and some French; numbers in Western digits. | Arabic interface, French SMS fine. | French interface. | French. |
| Today's tool | Spiral notebook under the till; sums by hand; pages get wet. | Asks "شحال عليا؟" ("how much do I owe?") and trusts the notebook. | Writes on scraps; Ahmed recopies. | Calls each manager. |
| Goals | Know who owes what; get paid without awkwardness; no accounting. | Know exactly what he owes and why; avoid surprises. | Record fast, no blame for mistakes. | One view of outstanding credit per shop. |
| Fears | Losing the notebook; an app that slows the queue; customers feeling watched. | Being overcharged; public shaming. | Being blamed for errors. | Staff giving uncontrolled credit. |
| Quote | "Bghit غير نعرف شكون عندو الفلوس ديالي وشحال." ("I just want to know who has my money and how much.") | "Bghit نعرف بالضبط شحال عليا." ("I want to know exactly how much I owe.") | "Khass تكون زربة." ("It has to be fast.") | "Je veux voir les trois boutiques sans appeler." |
| Design implications | 4-tap credit, big targets, balance everywhere, offline. | Web view, SMS per event, plain words, dispute button. | Limited role, no corrections, own name on every line. | Shop switcher + consolidated read-only view (P2). |

*Personas are proto-personas built from the brief and market context, not interviews. Validate in pilot (Q-01).*

---

## 4. Information architecture

### 4.1 Merchant navigation: final

```
Bottom bar (5 slots, 4 tabs + 1 action)
├─ Accueil      On vous doit · today strip · [Crédit] [Paiement] · À suivre · Dernières opérations
├─ Carnet       Customers sorted by amount owed (= Customers + Credit overview merged)
│   ├─ Search (name / phone) · filters: Doivent · En retard · Proche limite · Tous
│   ├─ Nouveau client → duplicate check
│   └─ Fiche client → Crédit · Paiement · Rappel · QR · Limite · Historique → Corriger
├─ ＋ Vente     Keypad → Comptant (done) | À crédit → client → confirm → success
├─ Activité     All money events: Tout · Crédits · Paiements, filter by staff/date
└─ Plus         Rapports · Équipe · Règles de crédit · Synchronisation · Ma boutique · Messages · Langue · Sécurité · Aide
```

**Evaluation of the spec's 7-item nav** (Home, Customers, New Sale, Credit, Payments, Reports, Settings):

| Spec item | Decision | Reason |
|---|---|---|
| Home | Kept | Daily operational glance |
| Customers + Credit | **Merged → Carnet** | In a hanout every customer *is* a credit account. A list sorted by amount owed answers "who owes me?" in one screen. Two tabs would show the same people twice. |
| New Sale | Kept as **central action** | The most important task, reachable in 1 tap from every tab |
| Payments | **Merged → Activité** | Payments are entered from the customer (you must know *who* paid). The list view is a filter of all activity. |
| Reports | **Moved → Plus** | P1, low frequency, owner-only |
| Settings | **Moved → Plus** | Low frequency |

The most important task (*Noter un crédit*) is reachable in **one interaction from anywhere** (central button) and from Home (Crédit button).

### 4.2 Customer navigation: final

No tab bar. One home screen (balance + Payer + recent operations), with QR and profile in the header. History → detail → *Signaler un problème*. Spec §9.2 lists Home/Balance/Transactions/Pay/Profile; Balance *is* Home and Pay is a button, so 5 tabs collapse to 1 screen + 3 drill-downs.

### 4.3 Role model

| Capability | Owner | Staff (Vendeur) | Customer |
|---|---|---|---|
| Cash sale, credit, payment, create customer, search, scan QR | ✓ | ✓ | — |
| Exceed credit limit | ✓ | Request owner approval | — |
| Change credit limit | ✓ | ✗ | ✗ (never) |
| Correct/reverse a transaction | ✓ | Request owner approval | Dispute only |
| See total outstanding, reports, aging | ✓ | ✗ | — |
| Manage staff, credit rules, shop | ✓ | ✗ | — |
| Send reminder | ✓ | ✓ (rate-limited) | — |
| View own account, history, pay, QR, dispute | — | — | ✓ |
| Multi-shop consolidated view | ✓ (P2) | ✗ | — |

### 4.4 Feature hierarchy and priority matrix

| Priority | Features |
|---|---|
| **P0 Critical** | Phone + OTP auth · shop setup · create customer + duplicate check · credit (amount-first keypad, picker, confirm, success) · payment · customer balance · ledger with balance-after · corrections via reversal · credit limits + over-limit handling · roles owner/staff · offline queue + pending/synced states · FR + AR RTL · customer web view (balance + history) · SMS on credit/payment |
| **P1 Important** | Customer QR + merchant scanner · reminders (manual) · notifications centre · reports (7/30 days, aging) · customer online payment (provider TBD) · dispute flow · sync centre with conflict resolution · cash-sale total · relevé export (PDF) |
| **P2 Enhancement** | Multi-shop switcher + consolidated view · automatic reminders · custom reports · CSV export · quick-item chips learned from usage · contact-picker import |
| **P3 Future** | Marketplace · loyalty · financing · supplier ordering · inventory |

---

## 5. User journey maps

Format per stage: **Action / Goal / Emotion / Pain point / System response / Opportunity**

### 5.1 Merchant onboarding
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Discover | Hears from a wholesaler or neighbour | Try without risk | Curious, sceptical | "Another app with fees?" | Welcome: 3 promises (free start, offline, SMS) + language | Language choice first, before any text-heavy screen |
| Phone | Types number | Get in | Neutral | Fear of passwords | +212 fixed prefix, tel keypad | No password ever |
| OTP | Reads SMS | Continue | Slight impatience | Switching apps | Android SMS autofill (WebOTP) | Zero typing when autofill works |
| Shop | Name + default limit | Feel set up | Ownership | Long forms | 2 fields + chips | Defaults pre-selected; everything editable later |
| First customer | Empty carnet | Start | Motivated | Blank screen | Empty state with one action + "Recopier mon carnet papier" | Migration path from paper is the real onboarding |

### 5.2 Merchant credit transaction (core)
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Total | Taps ＋, keys 12 + 8,50 + 7,50 | Get the total | Busy, queue waiting | Mental arithmetic | Running sum shown, total 28,00 | The keypad replaces the calculator too |
| Tender | Taps **À crédit** | Mark it on the account | Routine | — | Picker opens with title "Crédit de 28,00 MAD · pour qui ?" | Amount carried in the title, so no re-check is needed |
| Who | Taps Hassan in Récents | Find him fast | Routine | Scrolling long lists | Recents first, each with balance and limit | QR scan when the customer shows their phone |
| Check | Reads 120 → 148 | Be sure | Reassured | Fear of mis-tap | Sheet: amount, before/after, limit bar, SMS toggle | Over-limit diverts to a dedicated sheet |
| Commit | Taps Confirmer | Done | Relief | Network doubt | Success screen, ref, SMS sent; offline → *En attente* | 1 tap back to a new sale |

### 5.3 Merchant repayment
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Customer pays at counter | Opens Hassan (search/QR/home list) | Record it | Positive | Finding the customer | Carnet sorted by owed amount | "À suivre" puts likely payers on Home |
| Amount | Taps chip 50 or "Tout · 148,00" | Correct amount | Neutral | Typing | Presets + keypad; "Il restera 98,00" live | No mental subtraction |
| Commit | Enregistrer le paiement | Done | Satisfied | — | Success: 148 → 98, receipt SMS | Shareable receipt |

### 5.4 Customer balance check
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Notified | Gets SMS "achat 28,00, solde 148,00" | Know | Neutral → informed | Surprise purchases | Every credit triggers SMS (if enabled) | The SMS itself answers the question; the link is optional |
| Open | Taps link → enters OTP | See detail | Slight friction | OTP step | 6-digit OTP, session remembered 30 days | Session persistence removes repeat OTP |
| Read | Sees "Vous devez 148,00" + lines | Understand | Calm | Jargon | Plain words, balance-after on each line | Dispute button on every line |

### 5.5 Customer payment
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Decide | Taps Payer | Clear debt | Responsible | Unsure how much | Tout / 100 / 50 / Autre | Partial payment is normal, not a failure |
| Method | Card / mobile [TBD] / in shop | Use what they have | Cautious | Fees, trust | "Aucun frais KREDI", lock icon | In-shop option keeps cash users included |
| Wait | Processing | Certainty | Anxious | Double charge fear | Stepper, "ne fermez pas", idempotent | Explicit "aucun argent n'a été pris" on failure |
| Result | Success 148 → 0 | Closure | Relief | — | Receipt, merchant informed | — |

### 5.6 Offline transaction
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Network drops | Keeps working | Not be blocked | Unaware / worried | Apps that freeze | Blue banner, everything still enabled | Never block P0 actions offline |
| Records credit | Same 4 taps | Done | Slight doubt | "Did it save?" | Success with clock icon "En attente d'envoi", **Solde prévu** | Prévu ≠ confirmed, which keeps the server authoritative |
| Network back | Nothing | — | — | Manual retry | Auto-sync, idempotent op IDs; toast "3 opérations envoyées" | — |
| Conflict | Opens Synchro | Resolve | Concern | Opaque errors | Rejected op explained in words + 2 actions | Only conflicts require attention |

### 5.7 Transaction correction (and dispute)
| Stage | Action | Goal | Emotion | Pain | System | Opportunity |
|---|---|---|---|---|---|---|
| Notice error | Customer disputes, or merchant spots it | Fix | Embarrassed | Fear of looking dishonest | Dispute → merchant notification with customer's words | Dispute arrives with a one-tap "Corriger" |
| Correct | Opens line → Corriger → reason → right amount | Fix cleanly | Focused | Losing history | Preview: annulation −72, nouvel achat +27, new balance | Original stays, struck through, "Corrigé" |
| Inform | — | Restore trust | Relief | — | Auto SMS "achat corrigé 72 → 27, solde 170" | Correction strengthens trust instead of hiding the error |

### 5.8 Customer onboarding
Merchant creates customer → SMS "X vous a ajouté à son carnet" + link → OTP → home. No sign-up form, no password, no install. Customer can switch FR/AR on the first screen.

---

## 6. Task analysis

Primary interactions = deliberate taps/selections, excluding digit keys of the amount itself.

| Task | Target | Design | Path | Met? |
|---|---|---|---|---|
| Create customer | ≤ 5 | **4** | Carnet ＋ → Nom (type) → Tél (type) → Créer (limit pre-selected) | ✓ |
| Add credit | ≤ 5 | **4** (+ digits) | ＋ → [digits] → À crédit → Hassan → Confirmer | ✓ |
| Add credit from customer profile | ≤ 5 | **3** | Crédit → [digits] → Confirmer | ✓ |
| Record payment | ≤ 4 | **4** | Customer (Home list or Carnet) → Paiement → chip "Tout" → Enregistrer | ✓ (3 if the customer is in À suivre on Home) |
| View customer balance (merchant) | ≤ 2 | **1–2** | Carnet (balances shown in list) → tap for detail | ✓ |
| View balance (customer) | ≤ 2 | **0–1** | SMS itself shows balance; tap link (session remembered) | ✓ |
| Start customer payment | ≤ 2 | **1** | Payer (full balance pre-selected) | ✓ |
| Cash sale | — | **2** (+ digits) | ＋ → [digits] → Comptant | — |

If the customer is not in Récents, add 1 interaction (search or scan). Credit then becomes 5, still within target.

---

## 7. Screen inventory

All screens are on the canvas. ID = canvas file name prefix. ✓ = high-fidelity screen drawn; ◐ = covered by a shared screen/state, specified here.

| # | Brief screen | Canvas | Status |
|---|---|---|---|
| 1 | Welcome | M01 | ✓ |
| 2 | Phone number | M02 | ✓ |
| 3 | OTP | M03 | ✓ |
| 4 | Account verification | M04 (shop setup completes verification) | ✓ |
| 5 | Merchant dashboard | M05 | ✓ |
| 6 | New sale | M06 | ✓ |
| 7 | Sale type selection | M06 bottom (Comptant / À crédit) | ✓ merged by design |
| 8 | Customer selection | M07, M28 scanner | ✓ |
| 9 | Customer creation | M11, M12 duplicate | ✓ |
| 10 | Amount entry | M06, M15 | ✓ |
| 11 | Add items | M06 chips + "Ajouter une note ou des articles" | ◐ the note sheet reuses the bottom sheet + chips |
| 12 | Credit confirmation | M08, M10 over-limit | ✓ |
| 13 | Transaction success | M09, M09b cash, M16 payment | ✓ |
| 14 | Customers | M13 Carnet | ✓ |
| 15 | Customer profile | M14 | ✓ |
| 16 | Customer ledger | M17 | ✓ |
| 17 | Credit overview | M13 (merged, D-02) + Home hero | ✓ |
| 18 | Payments | M19 Activité "Paiements" filter | ✓ |
| 19 | Payment detail | C04 pattern (merchant variant adds "Noté par", device, sync status) | ◐ |
| 20 | Reports | M21 | ✓ |
| 21 | Notifications | S06 | ✓ |
| 22 | Staff management | M22 | ✓ |
| 23 | Credit settings | M23 | ✓ |
| 24 | Shop settings | M20 → Ma boutique (name, quartier, shop QR) | ◐ form uses M04 pattern |
| 25 | Profile | M20 header + Sécurité | ◐ |
| 26 | Offline state | M24, M24b | ✓ |
| 27 | Sync state | M25 | ✓ |
| 28 | Customer welcome | C01 | ✓ |
| 29 | Customer dashboard | C02 | ✓ |
| 30 | Balance | C02 (balance is home, D-03) | ✓ |
| 31 | Transactions | C03 | ✓ |
| 32 | Transaction detail | C04, C11 dispute | ✓ |
| 33 | Payment | C05 | ✓ |
| 34 | Payment confirmation | C06 processing | ✓ |
| 35 | Payment success | C07, C08 failure | ✓ |
| 36 | Customer notifications | Messages board (SMS/WhatsApp templates) | ✓ |
| 37 | Customer profile | C02 header → profile (name, language, SMS opt-out, sign out) | ◐ |
| 38 | Empty state | S01 | ✓ |
| 39 | Loading state | S02 | ✓ |
| 40 | Error state | S07, C08 | ✓ |
| 41 | Offline state | M24 | ✓ |
| 42 | Permission denied | S03 | ✓ |
| 43 | Session expired | S04 | ✓ |
| 44 | Account suspended | S05 | ✓ |
| — | Arabic RTL | A01 home, A02 keypad, A03 confirm, A04 customer | ✓ |

---

## 8. Wireframes

Low-fidelity wireframes for the 8 structural archetypes are on the canvas board **Wireframes** (Accueil, Montant, Choisir client, Confirmer, Succès, Fiche client, Client: mon compte, Client: payer). Every other screen is a composition of these archetypes:

```
┌────────────────────────┐   ┌────────────────────────┐   ┌────────────────────────┐
│ Shop · ☁ · 🔔          │   │ ← Nouvelle vente       │   │ ← Crédit 28 · pour qui?│
│ ON VOUS DOIT 4 850,00  │   │      12+8,50+7,50      │   │ [ 🔍 Nom ou tél      ] │
│ Ventes | Crédit | Enc. │   │      28,00 MAD         │   │ [QR]   [Nouveau]       │
│ [▲ Crédit][▼ Paiement] │   │   [note / articles]    │   │ Récents  HB 120 · 500  │
│ À suivre ×3            │   │  1 2 3 ⌫               │   │          FZ  85 · 1000 │
│ Dernières opérations   │   │  4 5 6 +               │   │          NB 472 ⚠      │
│                        │   │  7 8 9 C               │   │ Tous les clients       │
│ ⌂  📖  (＋)  ≡  ⋯       │   │  , 0 00 =              │   │                        │
└────────────────────────┘   │[Comptant][À crédit →]  │   └────────────────────────┘
                             └────────────────────────┘
(Wireframe icons above are ASCII sketches only; the product uses SVG icons, never emoji.)
```

---

## 9. High-fidelity UI specification: visual system "Carnet"

- **Mood:** a well-kept ledger. Paper-neutral ground, near-black ink, two meaningful colours. Restrained, high-contrast, legible in sunlight.
- **Typeface:** IBM Plex Sans + IBM Plex Sans Arabic, the same family designed for both scripts, so FR/AR switching does not change the visual voice. Amounts always use tabular figures (`tnum`) so columns align. UI UX Pro Max's fintech pairing recommended IBM Plex Sans; the Arabic sibling was added for bilingual parity.
- **Colour semantics** (contrast on white): ink #15201B 16.7:1 · credit #A6450C 6.0:1 · payment #0E6B4A 6.5:1 · warning #875800 6.1:1 · error #B42318 6.6:1 · info/sync #2350A6 7.6:1. All badge text on its soft background ≥ 7.5:1.
- **Shape:** radius 10 for buttons/fields, 12 for cards, 16 for sheets. Cards have a 1px border and no shadow. Only sheets and the central button cast shadows.
- **Density:** 16px gutter, 64px list rows, 56px primary buttons, 60px keypad keys.
- **Amounts:** always 2 decimals with a comma and a narrow no-break space for thousands (`2 450,00 MAD`). In hero amounts the decimals are 60% size. AR uses `درهم`, FR uses `MAD`. Amounts are wrapped in `<bdi dir="ltr">` in both locales.
- **Icons:** Lucide-style 2px stroke SVG, 24px (20 in rows). Direction icons (back, chevrons, undo, backspace, send) mirror in RTL. Money arrows ↗/↙ do **not** mirror: they mean up/down in value, not reading direction.

---

## 10. Design system

Tokens: see [tokens.json](tokens.json) (`color.*`, `spacing.*`, `radius.*`, `font.*`, `shadow.*`, `size.*`, `motion.*`). The canvas board **Design System** shows every token and component.

### 10.1 Component library and states

| Component | Anatomy | Default | Loading | Disabled | Error | Success | Offline |
|---|---|---|---|---|---|---|---|
| App shell | header + scroll + bottom nav, safe-area padding | ✓ | skeleton body | — | full-screen error (S07) | — | blue banner above header |
| Header | back (44px) · title · ≤2 icon buttons | ✓ | title skeleton | — | — | — | sync icon turns clock (blue) |
| Bottom nav | 4 tabs + central 58px Vente button, `aria-current` | ✓ | — | — | — | — | unchanged (never disabled) |
| Customer card/row | avatar initials · name · last activity · amount · badge | ✓ | row skeleton | greyed when account suspended | — | — | pending badge |
| Balance card | label · hero amount · limit bar · last payment | ✓ | skeleton | — | "Solde indisponible, réessayer" | count-up on change | "Solde prévu" label + clock |
| Transaction row | type icon tile · title · time+actor · signed amount · balance-after | ✓ | skeleton | — | badge Refusé | — | badge En attente |
| Credit status badge | icon + word, 24px | À jour / Proche limite / En retard / Relancé / Contestée | — | — | — | — | En attente |
| Credit button | terra-cotta, ↗ icon, label "Crédit" | ✓ | spinner + "Envoi…" | grey (no amount) | — | — | still enabled |
| Payment button | green, ↙ icon, label "Paiement" | ✓ | spinner | grey | — | — | still enabled |
| Customer selector | search + QR + new + Récents + all | ✓ | list skeleton | — | "Aucun client trouvé" + create | — | searches local cache |
| Amount input | expression line · hero amount · `role=status` | ✓ | — | — | shake-free inline message (e.g. "Montant maximum 10 000,00") | — | — |
| Numeric keypad | 4×4, phone order, + C = ⌫ | ✓ | — | keys disabled while submitting | — | — | — |
| Search | field with icon, debounced 200ms, min 2 chars | ✓ | spinner in field | — | "Pas de connexion, recherche locale" | — | local index |
| QR scanner entry | full-screen camera, frame, fallback to name search | ✓ | "Ouverture de la caméra…" | — | "Caméra refusée → chercher par nom" | haptic + jumps to confirm | works offline (opaque ID resolved in cache) |
| Confirmation sheet | grab · who · amount · before/after · limit · SMS toggle · primary · text | ✓ | primary spinner, sheet locked | — | inline banner with retry | → success screen | → offline success |
| Bottom sheet | 16 radius, scrim 50%, focus trapped, Esc/back closes | ✓ | — | — | — | — | — |
| Toast | ink background, ≤ 2 lines, optional "Annuler", 4s, `role=status` | ✓ | — | — | error toasts persist until dismissed | ✓ | — |
| Offline indicator | blue banner, tappable → sync centre | — | — | — | — | — | ✓ |
| Sync status | header icon: cloud-check (green) / clock (blue) / alert (red) | synced | syncing (rotating refresh, reduced-motion: static) | — | conflict | synced | pending |
| Empty state | icon tile · title · 1 sentence · 1 primary · optional text link | ✓ | — | — | — | — | — |
| Error state | icon · what happened · what to do · retry · help code | ✓ | — | — | ✓ | — | offline variant |
| Loading skeleton | shapes match final layout; `aria-busy` | ✓ | — | — | — | — | — |
| Notification card | type tile · title · amount sentence · time · optional actions | ✓ | — | — | — | — | — |
| Credit limit indicator | bar + "Disponible X" + "Limite Y"; colour by threshold (<80% credit, 80–100% warning, >100% error) + text | ✓ | — | — | over-limit text | — | — |
| Transaction timeline | day headers with daily net · rows | ✓ | skeleton | — | — | — | pending rows on top |
| Segmented control | 3 segments, `role=tablist` | ✓ | — | — | — | — | — |
| Toggle / radio / chip | 52×32 toggle, 24 radio, 40px chips | ✓ | — | ✓ | — | — | — |

### 10.2 Screen-level states

Every async screen defines: **Loading** (skeleton, never a blank spinner on lists) · **Empty** (S01 pattern) · **Error** (S07 pattern; money errors always state whether the balance changed) · **Offline** (banner + local data) · **Pending sync** (badge + "Solde prévu") · **Permission denied** (S03 sheet with "Demander à …").

---

## 11. Interaction specification

### 11.1 Amount entry
- Internal value in **centimes (integer)**. Typing `2` `8` gives 28,00 (whole MAD by default); `,` switches to centimes, max 2 decimals. Extra digits are ignored.
- `+` pushes the current value to the expression (`12,00 + 8,50 +`), `=` collapses it, `C` clears all, `⌫` deletes one digit; long-press `⌫` = clear.
- Max per transaction: configurable, default **10 000,00 MAD** (Q-12). Above it, an inline message appears and the tender buttons are disabled.
- Zero amount: tender buttons disabled. Their accessible label explains: "Saisissez un montant".
- Calculator vs plain keypad was evaluated: the "+" key adds 1 optional column and removes the need for a separate calculator, which the paper workflow implies. Phone layout (1 at top) is kept for consistency with payment apps and the OTP pad.

### 11.2 Credit flow rules
- Picker title restates the amount. The selected customer opens the confirmation sheet directly (no extra screen).
- Confirmation sheet computes **before/after from the last server-confirmed balance plus local pending ops**, labelled "prévu" when any pending op exists.
- Over-limit check happens **before** the sheet. Owner: "Ajouter quand même" (audit reason: over-limit override). Staff: "Demander l'accord d'Ahmed" (push to owner; the transaction stays *pending approval*, not posted).
- Primary button is disabled and shows a spinner on tap (**no double submit**). A `client_operation_id` is generated when the sheet opens and reused on retry.
- Success: an undo window is **not** offered as silent deletion. "Une erreur ? Corriger" opens the correction flow (reversal), in line with the immutable ledger.

### 11.3 Payment rules
- Presets: **Tout** (= balance), then round values below the balance (100, 50, 20) where applicable.
- Overpayment (> balance) is **blocked** in MVP with "Hassan doit 148,00 MAD. Le paiement ne peut pas dépasser ce montant." (Q-05 on prepaid credit).
- Live "Il restera X" under the amount.

### 11.4 Corrections (reversal)
- Owner only. Reasons: Mauvais montant · Mauvais client · Noté deux fois · Autre (free text required).
- Preview shows reversal line + replacement line + resulting balance before commit.
- Display: original line struck through with "Corrigé" badge; one grouped "Correction" row with `72,00 → 27,00` and net (−45,00). The ledger stores two lines (reversal + replacement) per spec §11.1. The UI groups them for comprehension.
- Customer receives a correction SMS automatically.

### 11.5 Duplicate prevention (customer creation)
- **Phone match (same shop): hard stop.** Inline card shows the existing customer with balance; the only actions are "Ouvrir le compte" or "Changer le numéro".
- **Name similarity (≥ 0.85 similarity, different phone): soft warning.** "Un client au nom proche existe : Hassan B. (06 61 …)" with "C'est lui" / "C'est quelqu'un d'autre".
- Phone is normalised to E.164 (+2126XXXXXXXX / +2127XXXXXXXX) before comparison.

### 11.6 Offline and sync
- Detection: `navigator.onLine` + failed request + heartbeat. The banner appears after 3 s of confirmed loss, so it does not flash.
- P0 actions never disabled offline. Customer search uses the local index (IndexedDB) of the merchant's customers.
- Queue is persisted; sync starts automatically on reconnect with exponential backoff. Each op carries `client_operation_id`.
- States per op: `pending` (blue clock) → `synced` (badge disappears; toast "3 opérations envoyées") or `rejected` (red, needs action) or `failed-retrying` (blue, automatic).
- Rejected ops are explained in words ("la limite de Naima était déjà atteinte") with 2 actions. **Never** silently dropped.
- "Solde prévu" replaces "Nouveau solde" whenever the figure includes unconfirmed ops (spec §18: client never invents an authoritative balance).
- Session expiry while ops are pending: S04 tells the merchant the ops are kept; they sync after re-auth.

### 11.7 Search
- Server-side indexed search on name (accent/diacritic-insensitive, Latin + Arabic script, transliteration-tolerant: "Hassan" ≈ "حسن" is P2) and phone (suffix match on last 4+ digits).
- Debounce 200 ms; min 2 chars; first 20 results; paginated. Never loads the full customer list into the browser. The offline index stores only id, name, phone suffix and last known balance.

### 11.8 Transitions and motion
| Interaction | Motion | Duration |
|---|---|---|
| Key press | background darken | 120 ms |
| Sheet in / out | slide up / down | 200 / 150 ms |
| Success screen | check scales 0.9 → 1 + fade | 200 ms |
| Balance change | number count-up old → new | 400 ms max |
| Sync icon | rotate while syncing | continuous only while active |
| Screen push | none or 150 ms fade (speed first) | — |
`prefers-reduced-motion`: all transforms off, count-up off, final values shown immediately.

### 11.9 Validation messages (FR / AR)
| Field | Rule | FR | AR |
|---|---|---|---|
| Phone | 9 digits after +212, starts 5/6/7 | Le numéro doit avoir 9 chiffres après +212. | الرقم خاصو 9 أرقام من بعد +212. |
| Name | 2–60 chars | Écrivez au moins 2 lettres. | كتب على الأقل جوج حروف. |
| Amount | > 0, ≤ max | Saisissez un montant. / Montant maximum 10 000,00 MAD. | دخّل المبلغ. / أقصى مبلغ 10 000,00 درهم. |
| OTP | 6 digits, 5 tries | Code incorrect. Il vous reste 3 essais. | الكود غالط. باقي ليك 3 محاولات. |
| Limit | ≥ current balance, or explicit confirm | La limite est plus basse que ce que Naima doit déjà (472,00). | الحد قل من اللي عليها دابا (472,00). |

### 11.10 Error copy rules
Every error states: **what happened · whether money/balance changed · what to do**. No codes except a short support code at the end (`E-CAR-504`). Examples are on screens C08, S07 and M25.

---

## 12. Notification experience

Templates (FR + AR) are on the canvas board **Messages**. Rules:
- Event-driven: credit, payment, correction, welcome, reminder (manual P1, automatic P2), OTP.
- Each message: shop name first · what · amount · new balance · optional link. Max 160 GSM chars (FR) / 70 UCS-2 chars per segment (AR), so AR templates may need 2 segments (cost, Q-02).
- Never sent to the customer: the words *dette*, *retard*, *impayé*, دين.
- Link contains an opaque token only, no amount or name.
- Quiet hours 21:00–08:00 for reminders (not for transaction receipts).
- Notification failure never rolls back the transaction. Merchant sees "SMS non remis" in S06.

---

## 13. QR experience

| QR | Shown by | Scanned by | Payload | Result |
|---|---|---|---|---|
| Customer ID | Customer (C09) | Merchant (M28) | Opaque, signed, rotating token (e.g. 5-min TTL, cached offline-verifiable signature) | Opens confirm sheet for that customer in the current sale |
| Merchant ID | Shop sticker / Ma boutique | Customer phone camera | Static opaque shop token → kredi URL | Opens the customer's account at that shop (after OTP) or join request |
| Payment initiation | Customer account | — | Same as merchant ID + intent=pay | Opens C05. Amount is chosen on the device, never encoded |

Never encoded: balance, limit, name, phone, auth secrets (spec §19). Copy on C09 states it.

---

## 14. Language and localisation

- **Locales:** `fr-MA`, `ar-MA`. Language chosen on the first screen; switchable in Plus → Langue and on the customer access screen. Per-user, independent for merchant and customer.
- **Copy voice:** Arabic uses Darija-friendly words that read naturally in Arabic script: الكريدي (credit), خلاص / خلّص (payment / pay), الباقي عليك (what you owe), الكناش (the notebook), زبون (customer). MSA is used where Darija is awkward in writing (إشعارات, الحد). Must be reviewed by native Moroccan speakers (Q-04).
- **RTL:** `dir="rtl"` on the root; CSS logical properties only (`margin-inline-start`, `inset-inline-start`); flex rows mirror automatically; directional icons mirror; money arrows do not.
- **Numbers:** Western digits 0–9 in both locales (Moroccan standard). Decimal comma, narrow-NBSP thousands. Amount strings wrapped in `<bdi dir="ltr">` so "148,00 درهم" never reorders.
- **Currency:** FR "MAD", AR "درهم". ISO `MAD` stored with every amount.
- **Phone:** always displayed LTR, grouped `06 61 98 22 14`; input with fixed `+212` prefix.
- **Dates:** relative for < 7 days ("Hier", "البارح"), then `28 sept.` / `28 شتنبر` (Moroccan month names in AR, not Levantine أيلول). 24h time.
- **Forms:** labels above fields; in RTL the label and text align right, while phone and amount inputs stay LTR inside.

---

## 15. Responsive specification

| Breakpoint | Layout |
|---|---|
| **Mobile < 600px** (primary) | As drawn: single column, bottom nav, sheets from bottom, 16px gutters |
| **Tablet 600–1023px** | Bottom nav → left rail (icons + labels). Carnet becomes list + detail (customer list 360px, profile right). Keypad stays bottom-anchored in a 420px column. Sheets become centred dialogs (max 480px). |
| **Desktop ≥ 1024px** | Left sidebar 240px; Home becomes 2 columns (hero + today left, À suivre + recent right); Carnet a sortable table (name, phone, owed, limit, last activity, status) with keyboard navigation; Reports gain CSV export. Core flows (sale, credit, payment) **unchanged**: same keypad in a centred 420px panel, physical keyboard digits work, Enter confirms. |

Customer web view: max-width 480px centred on any screen.

---

## 16. Accessibility specification (WCAG 2.2 AA)

| Area | Requirement |
|---|---|
| Contrast | Text ≥ 4.5:1 (all tokens ≥ 4.9:1 on their backgrounds); non-text UI ≥ 3:1 (field borders #BFC2B9 on white are 1.8:1, so **fields also rely on label + 1.5px border + focus ring**; flagged for review in Q-11) |
| Status not by colour | Credit/payment: colour + arrow + sign + word. Badges: icon + word. Limit bar: text "Disponible X" always present |
| Touch | ≥ 48×48 targets (keypad 60, buttons 56/48, icon buttons 44 with 48 hit area via padding), ≥ 8px spacing |
| Keyboard | Full tab order matching visual order; keypad accepts physical digits; Enter = primary; Esc closes sheets; visible 3px blue focus ring |
| Screen reader | Real `<button>`, `<a>`, `<input>` with labels; amount display `role="status" aria-live="polite"`; success `aria-live="assertive"`; sheets `role="dialog" aria-modal` with focus trap and return; icon buttons have `aria-label`; amounts read as "plus vingt-huit dirhams" via `aria-label` on the signed figure |
| Errors | Inline next to field, `aria-invalid` + `aria-describedby`; never only at top |
| Motion | `prefers-reduced-motion` honoured (§11.8) |
| RTL | Mirrored layouts verified screen by screen (A01–A04 show the pattern); `lang="ar"` on the root |
| Text resize | Layout survives 200% font scale: rows wrap, amounts never truncate (names truncate with ellipsis) |
| Literacy | Icons accompany every primary action; numbers do the heavy lifting; audio read-back of the confirmation is a P2 idea (Q-09) |

---

## 17. Developer handoff (per screen)

Common to all merchant screens: **API auth** = session cookie; **tenant** = derived server-side from session; never pass `shop_id` from client for authorization.

| Screen | Purpose | Components | Data required | Actions | States | Validation | API | Responsive |
|---|---|---|---|---|---|---|---|---|
| M01 Bienvenue | Pick language, start | Logo, list, 2 buttons | — | Set locale → M02 | default | — | — | centred 480 on desktop |
| M02 Téléphone | Get phone | Field (+212), button | — | Request OTP | default, loading, error (rate limited: "Réessayez dans 2 min") | MA mobile regex | `POST /api/auth/request-otp` | — |
| M03 Code | Verify | OTP 6 boxes, timer | phone | Verify; resend after 60s | default, verifying, wrong (tries left), locked | 6 digits | `POST /api/auth/verify-otp` | — |
| M04 Boutique | Create tenant | 2 fields, chips, toggle | — | Create shop | default, saving, error | name 2–60 | `POST /api/shops` | — |
| M05 Accueil | Daily glance + entry to 2 verbs | Hero balance, 3-cell strip, 2 buttons, 2 lists, nav | outstanding total, count owing, today's sales/credit/collected, attention list (≤3), last 3 ops, sync state | → M06, → M07(payment mode), → M13, → M14 | loading skeleton, empty (S01), offline (M24), error | — | `GET /api/shops/:id/dashboard` | 2 columns ≥1024 |
| M06 Vente montant | Enter amount, choose tender | Expression, hero amount, chips, keypad, 2 buttons | quick item labels (shop config) | Comptant → cash sale; À crédit → M07 | zero (disabled), over max, submitting | 0 < x ≤ max | cash: `POST /api/shops/:id/sales` (**new endpoint**, not in master spec, see Q-06) | 420 panel |
| M07 Choisir client | Who | Search, QR, new, Récents, all | recent customers (10) with balance + limit; search results | select → M08 / M10; scan → M28; new → M11 | loading, no results (+ create), offline (local index) | search ≥2 chars | `GET /api/customers?query=&limit=20` (**new**), `GET /api/customers/recent` (**new**) | list+detail on tablet |
| M08 Confirmer | Final check | Sheet: who, amount, before/after, limit bar, SMS toggle | account balance, limit, status, pending ops | Confirm → M09 / M24b | submitting (locked), error banner + retry, offline | limit, account active | `POST /api/accounts/:id/credit` with `client_operation_id`, `note`, `notify` | centred dialog ≥600 |
| M09 Succès crédit | Prove it worked | Check, amount, before/after card, ref, 3 actions | posted txn (id, ref, balance_after, notified) | Terminé → M05; compte → M14; Corriger → M18 | posted, pending (M24b) | — | response of credit POST | — |
| M10 Limite dépassée | Decide on over-limit | Alert sheet | balance, limit, amount, role | Override (owner) / request approval (staff) / change / cancel | — | — | credit POST with `override_reason` or `POST /api/approvals` (**new**) | — |
| M11 Nouveau client | Create fast | Contacts button, 2 fields, chips, toggle | default limit | Create → M14 | saving, duplicate (M12), error | name, phone, E.164 | `POST /api/customers` (409 on duplicate phone returns existing summary) | — |
| M12 Doublon | Prevent duplicates | Error field, existing card | existing customer summary | Open existing; change number | — | — | 409 payload | — |
| M13 Carnet | Who owes me | Search, total, filter chips, sort, rows | paginated accounts sorted by balance desc; counts per filter | → M14; + → M11 | loading, empty (S01), error (S07), offline (cached) | — | `GET /api/reports/credit?filter=&sort=&cursor=` | table ≥1024 |
| M14 Fiche client | Account + actions | Identity, balance card, 2 verbs, 3 secondary, history (3) | account (balance, limit, status, last payment), 3 latest ops | Crédit → M06(prefilled), Paiement → M15, Rappel, QR, Limite, Historique | loading (S02), suspended, offline | — | `GET /api/customers/:id/account` | detail pane |
| M15 Paiement montant | Record repayment | Balance line, amount, presets, keypad, button | balance | Save → M16 | zero/over balance disabled + message, submitting, offline | 0 < x ≤ balance | `POST /api/accounts/:id/payment` + `client_operation_id` | — |
| M16 Succès paiement | Prove it | as M09 | posted payment | Terminé, share receipt | posted, pending | — | — | — |
| M17 Historique | Full ledger | Segmented filter, current balance, day groups, rows | ledger page (20), daily net | Tap row → detail / M18 (owner) | loading, empty ("Aucune opération"), error | — | `GET /api/accounts/:id/ledger?cursor=&type=` | — |
| M18 Corriger | Reversal | Sheet: reason radios, amount, preview | original txn | Correct → M17 | submitting, error, permission denied (S03) | reason required; amount > 0 | `POST /api/transactions/:id/reversal` (**new**, implements spec §11.1) | dialog |
| M19 Activité | All money events | Segmented, day groups with nets | shop ledger page | Filter; tap → M14 | loading, empty, offline (local + pending) | — | `GET /api/shops/:id/ledger` (**new**) | table ≥1024 |
| M20 Plus | Secondary areas | Profile card, 3 menu groups | user, role | Navigate | staff sees reduced menu | — | — | sidebar ≥1024 |
| M21 Rapports | Owner overview | Period segment, 4 KPI, bar chart, aging | aggregates | Period, export | loading, empty, error | owner only | `GET /api/reports/credit?period=` | wider chart |
| M22 Équipe | Staff | List, permission card, button | staff list | Invite (phone), revoke | pending invite | owner only | `POST/DELETE /api/shops/:id/staff` (**new**) | — |
| M23 Règles | Credit policy | Chips, toggles | settings | Save on change (auto) | saving toast, error revert | owner only | `PATCH /api/shops/:id/settings` (**new**) | — |
| M24/M24b Offline | Keep working | Banner, pending badges, prévu label | local queue | — | — | — | queued for `POST /api/sync` | — |
| M25 Synchro | See/resolve queue | Summary, rejected cards, pending list | queue + server verdicts | Retry, resolve, delete local op | syncing, all synced, conflict | — | `POST /api/sync` | — |
| M28 Scanner | Identify by QR | Camera, frame, fallback | — | Resolve token → M08 | permission denied, invalid/expired QR | signature + TTL | `POST /api/qr/resolve` (**new**) | webcam on desktop |
| C01 Accès | Customer auth | Language, OTP | masked phone (from link token) | Verify → C02 | wrong code, expired link | 6 digits | `POST /api/auth/verify-otp` (customer scope) | max 480 |
| C02 Mon compte | Balance + pay | Balance card, Payer, 3 ops | account for this shop | Payer → C05; QR → C09; history → C03 | loading, multiple shops (shop switcher), error | — | `GET /api/me/accounts/:id` (**new**, customer scope) | max 480 |
| C03/C04 Historique / Détail | Understand lines | Rows, KV card | ledger, txn detail | Signaler → C11 | empty, loading | — | `GET /api/me/accounts/:id/ledger` | — |
| C05 Payer | Choose amount + method | Options, methods | balance, enabled methods | Pay → C06 | method unavailable, offline ("connexion requise") | amount ≤ balance | `POST /api/payments` (provider TBD) | — |
| C06–C08 Paiement | Status | Stepper, result | payment status (poll/SSE) | Retry / back | processing, success, failed, timeout ("en vérification": never claims failure before provider says so) | — | `GET /api/payments/:id` | — |
| C09 Mon QR | Identify | QR, name, privacy note | rotating token | — | refreshing, offline (last token + expiry note) | — | `GET /api/me/qr` (**new**) | — |
| C11 Signaler | Dispute | Reason radios, text | txn | Send → txn marked Contestée | sending, sent, error | reason required | `POST /api/accounts/:accountId/disputes` | — |

Endpoints marked **new** are UX-driven additions to the master spec §17 API list. They need architect sign-off (Q-06).

---

## 18. UX acceptance criteria (observable)

**Credit (M06–M09)**
1. From Home, a tester records a 28,00 MAD credit for a recent customer in ≤ 4 taps excluding digits, in ≤ 10 s median (pilot measure).
2. Confirmation shows customer name, amount, current balance, new balance and limit before commit.
3. Double-tapping Confirmer creates exactly one transaction (verified in ledger).
4. Success screen shows signed amount, before/after, reference and time, and announces "Crédit ajouté" to screen readers.
5. Credit above limit never posts without the owner override or approval path.

**Payment (M15–M16)**
6. "Tout" preset equals the server balance exactly. "Il restera" updates on every key.
7. Amount above balance cannot be submitted, and the message names the balance.

**Customer creation (M11–M12)**
8. Entering an existing phone (any formatting: 0661…, +212661…, 661…) shows the existing customer and disables creation.

**Carnet / Home**
9. Home shows total owed and number of customers owing without scrolling on a 360×740 viewport.
10. Carnet default order is balance descending; overdue customers carry both a red badge and the word "En retard".

**Ledger / correction**
11. A corrected transaction remains visible (struck through, "Corrigé") on both merchant and customer views; balance-after values are consistent line by line.
12. Staff attempting a correction sees S03 and no reversal is created.

**Offline**
13. With network disabled, credit and payment flows complete. The success screen shows "En attente d'envoi" and "Solde prévu".
14. On reconnect, pending ops sync without user action. Replaying the same op twice results in one ledger entry.
15. A server-rejected op appears in M25 with a plain-language reason and two actions. The merchant is notified via the header icon.

**Customer**
16. From the SMS link, a customer with a remembered session sees their balance in 1 tap.
17. Customer payment failure screen states that no money was taken and shows the unchanged balance.
18. QR payload contains no balance, name or phone (inspected).

**Localisation and accessibility**
19. Switching to Arabic mirrors every screen; amounts, phone numbers and references stay LTR and unbroken.
20. All text meets 4.5:1. All interactive targets are ≥ 48×48. Every flow is completable with keyboard only on desktop.
21. With `prefers-reduced-motion`, no transform animations play.

---

## 19. Design decisions

| ID | Decision | Why | Alternatives considered |
|---|---|---|---|
| D-01 | **Amount-first** new sale; tender (Comptant / À crédit) after the amount | Matches the counter gesture (total, then "mark it"); one keypad serves cash and credit; benchmarked on Square/SumUp | Brief's Credit → Customer → Amount: same tap count but splits the decision before the merchant has the total |
| D-02 | Merge Customers + Credit into **Carnet** tab; Payments into **Activité**; Reports + Settings into **Plus** | 5-slot limit; no duplicated lists; "who owes me?" in 1 tap | Spec's 7 items (fails bottom-nav limit) |
| D-03 | Customer app: **no tab bar**, balance is home | 5 tabs for 3 tasks is overhead; customers visit rarely | Spec §9.2 tabs |
| D-04 | Customer access = **web link + OTP, no install** | Removes app-store drop-off; works on any phone | Native app |
| D-05 | Two semantic colours: **terra-cotta credit / green payment**, always with arrow + sign + word | Direction must be instant; red would read as "error/danger" and shame the customer; colour-blind safe via redundancy | Red/green; single brand colour |
| D-06 | Neutral **ink** for generic primary buttons | Keeps colour meaningful; best outdoor contrast | Brand colour primary |
| D-07 | **IBM Plex Sans + IBM Plex Sans Arabic** | One family for both scripts, tabular figures, fintech tone (UI UX Pro Max typography match) | Noto Sans Arabic + Inter; Noto Naskh (too traditional for UI) |
| D-08 | **Rejected UI UX Pro Max's generated palette** (amber + purple on dark navy) | It came from a crypto-fintech profile and clashes with the brief: "avoid generic AI dashboard aesthetics", outdoor light, trust. Kept its style direction (Minimalism/Swiss), typography, motion level and anti-patterns | Use as-is |
| D-09 | Corrections shown as **one grouped row** in UI, two lines in ledger | Comprehension for non-accountants without breaking immutability | Show raw reversal + replacement only |
| D-10 | **"Solde prévu"** label whenever unsynced ops are included | Spec §18: client never shows an authoritative balance it invented | Hide balance offline (worse UX) |
| D-11 | Overpayment **blocked** in MVP | Avoids negative balances/credit notes complexity | Allow and hold as credit (Q-05) |
| D-12 | No "Are you sure?" modal on credit; the confirm **sheet** is the check | Speed for the most frequent action; still shows before/after | Extra modal |
| D-13 | Customer-facing copy never uses *dette / retard / دين* | Protects the merchant–customer relationship | Collection-style copy |
| D-14 | Western digits in Arabic UI | Moroccan everyday practice; avoids mixed-digit errors | Eastern Arabic digits ٠١٢ |
| D-15 | Cash sale recorded only as a total (no customer) | Needed for "Ventes du jour" without becoming a POS | Omit cash entirely (dashboard would be wrong) |

---

## 20. Design validation (self-assessment, to be tested)

| Question | Answer from design | Evidence still needed |
|---|---|---|
| First-time merchant knows what to do? | Empty state has one action; Home has 2 labelled verbs | 5-merchant usability test |
| Record credit without training? | 4 taps, labels in their words | Timed first-use test |
| Customer understands balance immediately? | "Vous devez 148,00 MAD" as the first line, plain words | 5-customer comprehension test |
| Credit vs payment distinguishable? | Colour + arrow + sign + word, everywhere | Colour-blind check + test |
| One-handed? | Primary actions in bottom 40% of screen; nav in thumb zone | Device test on 6.1"–6.7" phones |
| Clear in Arabic RTL? | A01–A04 drawn; logical CSS | Native-speaker review (Q-04) |
| Works during network loss? | M24/M24b/M25 states | Field test in low-signal area |
| Success communicated? | Full-screen success with before/after + live region | — |
| Trustworthy? | References, actor names, immutable corrections, no jargon | Trust interview items |
| Lower cognitive load? | 4 tabs, 2 verbs, 1 primary per screen | SUS / SEQ in pilot |

---

## 21. Open questions

| ID | Question | Why it matters |
|---|---|---|
| Q-01 | Can we run 5+5 moderated tests with real hanout owners and customers (Casablanca/Rabat) before engineering? | All personas and scores are assumptions until then |
| Q-02 | SMS vs WhatsApp provider and per-message cost; is Arabic 2-segment SMS acceptable? | Drives default notification settings |
| Q-03 | Payment provider(s) for customer online payment (spec Q1) | C05 methods are placeholders |
| Q-04 | Who reviews Darija/Arabic copy? Preference between Darija-in-Arabic-script vs MSA for formal screens? | Copy credibility |
| Q-05 | Allow customer prepayment / credit balance? | Overpayment currently blocked |
| Q-06 | Approve UX-driven API additions (cash sales, search, recent customers, reversal, approvals, staff, settings, QR resolve, customer-scope endpoints)? | Handoff completeness |
| Q-07 | Offline scope: how long can the app run offline, and is customer creation allowed offline (duplicate risk)? | Spec open decision 7 |
| Q-08 | Should staff see individual customer balances (needed at counter) but not totals? Current design: yes | Privacy vs usability |
| Q-09 | Low-literacy support: audio read-back of amounts, or icon-only mode? | Inclusion |
| Q-10 | Pricing (free tier?) affects onboarding copy "Gratuit pour commencer" | Marketing promise |
| Q-11 | Input border contrast (1.8:1) is compensated by labels/focus. Accept, or darken to #8A918C (3.2:1)? | WCAG 1.4.11 strictness |
| Q-12 | Max transaction amount default (proposed 10 000 MAD)? | Fraud/typo guard |
| Q-13 | Do LaCridi and Lehri Pro exist as products? Please share links | Benchmark completeness |
| Q-14 | Brand name/logo: is "KREDI" final, and is a visual identity in scope? | Canvas uses a placeholder mark |

---

## 22. Phase 1 completion status

| Criterion | Status |
|---|---|
| Competitive research documented | ✓ (§1, with verification levels) |
| Moroccan competitors benchmarked | ✓ 5 verified + 2 unverified flagged |
| International patterns benchmarked | ✓ pattern-level |
| Personas | ✓ proto-personas (validation pending Q-01) |
| Information architecture | ✓ proposed; **awaiting approval** |
| Merchant / customer / core journeys | ✓ §5 |
| Wireframes | ✓ canvas board + §8 |
| High-fidelity screens | ✓ 49 screens on canvas |
| Design system, tokens, component states | ✓ §10 + tokens.json + canvas board |
| Responsive, RTL, accessibility | ✓ §14–16 (tablet/desktop specified, not drawn) |
| Error, empty, offline states | ✓ |
| Developer handoff | ✓ §17 |
| UX acceptance criteria | ✓ §18 |
| Design decisions | ✓ §19 |
| **Approval gate** | ✗ needs your sign-off on IA (D-02, D-03), D-01 and open questions before engineering |

---

### Sources

- Lhanout: https://lhanout.ma/
- Karny: https://karny.ma/fr
- Hanout OS: https://gethanout.store/
- iGoodar: https://igoodar.com/logiciel-gratuit-de-gestion-de-commerce-au-maroc/
- Caissa (POS comparison 2026): https://caissa.ma/blog/logiciel-pos-maroc-comparatif-2026
- HanoutPro (Google Play): https://play.google.com/store/apps/details?id=com.hanoutpro.client
- HANOT+ (demo project): https://github.com/salouaulk3/Hanout-Plus
- Lehri.ma: https://lehri.ma/market/
- Khatabook: https://apps.apple.com/us/app/id6633420817 · https://startuptalky.com/khatabook-success-story/
- Context, "moul lhanout" credit tradition: https://medias24.com/2020/07/24/covid-19-moul-lhanout-a-lui-aussi-soutenu-les-menages-pendant-le-confinement/
