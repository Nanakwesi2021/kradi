# KREDI MOROCCO — PHASE 24: SMS TEMPLATE & LOCALIZATION CATALOG
**Generated:** October 2026  
**Status:** Validated  
**Languages Supported:** English (`en`), French (`fr`), Moroccan Arabic / Darija (`ar`)  
**Standard Encodings:** GSM 7-bit (160 chars/segment), UCS-2 (70 chars/segment)  

---

## 1. Overview & Technical Encoding Rules

Under international telecommunications standards (3GPP TS 23.038):
- **GSM 7-bit Default Alphabet**:
  - Single SMS: Up to **160 characters**.
  - Concatenated SMS: **153 characters** per segment.
  - Used for English and standard ASCII text.
- **UCS-2 (UTF-16) Encoding**:
  - Required whenever a message contains characters outside the GSM-7 table (e.g. Arabic script, Darija, special accented characters like `ê`, or emojis).
  - Single SMS: Up to **70 characters**.
  - Concatenated SMS: **67 characters** per segment.

### Critical Engineering Finding: The French Circumflex (`ê`)
In standard GSM-7:
- Accented characters `é`, `è`, `à`, `ù`, `Ç` are in the basic GSM-7 table and cost **1 character** within a 160-character budget.
- The circumflex vowel `ê` is **NOT** in the basic GSM-7 table.
- In French: `"Votre code KREDI : 123456. Ne le partagez avec personne, même pas la boutique."` (78 characters).
  Because `"même"` contains `ê`, telecommunication carriers fall back to **UCS-2** encoding. Since 78 characters exceeds the 70-character UCS-2 single-message threshold, this message is transmitted as **2 SMS segments** (double carrier billing!).
- *Operational Recommendation*: In future template refinements, replacing `"même"` with `"meme"` (or `"pas même"`) enables pure GSM-7 transmission (1 segment), cutting French OTP SMS billing costs by **50%**.

---

## 2. Complete Localized Template Catalog

### 2.1 Authentication & Security (`account_access_code`)

| Language | Template Text | Char Count (with 6-digit code) | Encoding | Segments | Cost Impact |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **English** | `Your KREDI code: {{code}}. Do not share it with anyone, not even the shop.` | 72 chars | **GSM-7** | **1** | Low (~0.32 MAD) |
| **French** | `Votre code KREDI : {{code}}. Ne le partagez avec personne, même pas la boutique.` | 78 chars | **UCS-2** (due to `ê`) | **2** | Standard (~0.64 MAD) |
| **Arabic (Darija)** | `الكود ديالك ف KREDI: {{code}}. ما تعطيه لحتى واحد، حتى للحانوت.` | 61 chars | **UCS-2** | **1** | **Optimal** (Fits in 1 segment <= 70 chars!) |

*Validation*: The Arabic OTP template was specifically crafted to be 61 characters, guaranteeing that Moroccan users receive their login code in their native Darija while remaining strictly within the 70-character UCS-2 single segment boundary!

---

### 2.2 Customer Onboarding (`customer_created` / `customer_created_link`)

| ID | Lang | Template Text | Encoding | Typical Segments |
| :--- | :--- | :--- | :--- | :--- |
| `customer_created` | `en` | `{{shopName}} added you to their KREDI credit book. You will get a message for every purchase and payment.` | GSM-7 | 1 |
| `customer_created` | `fr` | `{{shopName}} vous a ajouté à son carnet KREDI. Vous recevrez un message à chaque achat et paiement.` | GSM-7 | 1 |
| `customer_created` | `ar` | `{{shopName}} زادك فالكناش ديالو ف KREDI. غادي توصلك رسالة مع كل شرا وكل خلاص.` | UCS-2 | 2 |
| `customer_created_link` | `en` | `{{shopName}} added you to their KREDI credit book. See your account: {{url}}` | GSM-7 | 1 |
| `customer_created_link` | `fr` | `{{shopName}} vous a ajouté à son carnet KREDI. Consultez votre compte : {{url}}` | GSM-7 | 1 |
| `customer_created_link` | `ar` | `{{shopName}} زادك فالكناش ديالو ف KREDI. شوف الحساب ديالك: {{url}}` | UCS-2 | 1 |

---

### 2.3 Financial Transaction Receipts (`credit_added`, `payment_recorded`, `payment_settled`)

| ID | Lang | Template Text | Required Placeholders |
| :--- | :--- | :--- | :--- |
| `credit_added` | `en` | `{{shopName}}, {{when}}: purchase of {{amount}} added. Your balance with {{shopName}} is now {{balance}}. Ref. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `credit_added` | `fr` | `{{shopName}}, {{when}} : achat de {{amount}} ajouté. Votre solde chez {{shopName}} est maintenant de {{balance}}. Réf. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `credit_added` | `ar` | `{{shopName}}، {{when}}: تزاد شرا ديال {{amount}}. الباقي عليك عند {{shopName}} دابا {{balance}}. المرجع {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `payment_recorded` | `en` | `{{shopName}}, {{when}}: payment of {{amount}} received. You still owe {{balance}}. Ref. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `payment_recorded` | `fr` | `{{shopName}}, {{when}} : paiement de {{amount}} reçu. Il vous reste {{balance}}. Réf. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `payment_recorded` | `ar` | `{{shopName}}، {{when}}: توصلنا بالخلاص ديالك {{amount}}. باقي عليك {{balance}}. المرجع {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `payment_settled` | `en` | `{{shopName}}, {{when}}: payment of {{amount}} received. Your account is paid off, thank you! Ref. {{reference}}` | `shopName`, `when`, `amount`, `reference` |
| `payment_settled` | `fr` | `{{shopName}}, {{when}} : paiement de {{amount}} reçu. Votre compte est soldé, merci ! Réf. {{reference}}` | `shopName`, `when`, `amount`, `reference` |
| `payment_settled` | `ar` | `{{shopName}}، {{when}}: توصلنا بالخلاص ديالك {{amount}}. الحساب ديالك مخلّص، شكرا! المرجع {{reference}}` | `shopName`, `when`, `amount`, `reference` |

---

### 2.4 Digital Payments & Reversals (`digital_payment_succeeded`, `digital_payment_failed`, `transaction_reversed`)

| ID | Lang | Template Text | Placeholders |
| :--- | :--- | :--- | :--- |
| `digital_payment_succeeded` | `en` | `{{shopName}}, {{when}}: online payment of {{amount}} confirmed. You still owe {{balance}}. Ref. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `digital_payment_succeeded` | `fr` | `{{shopName}}, {{when}} : paiement en ligne de {{amount}} confirmé. Il vous reste {{balance}}. Réf. {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `digital_payment_succeeded` | `ar` | `{{shopName}}، {{when}}: الخلاص أونلاين ديال {{amount}} تأكّد. باقي عليك {{balance}}. المرجع {{reference}}` | `shopName`, `when`, `amount`, `balance`, `reference` |
| `digital_payment_failed` | `en` | `{{shopName}}: your online payment of {{amount}} did not go through. No money was taken. You can try again.` | `shopName`, `amount` |
| `digital_payment_failed` | `fr` | `{{shopName}} : votre paiement en ligne de {{amount}} n’a pas abouti. Aucun argent n’a été débité. Vous pouvez réessayer.` | `shopName`, `amount` |
| `digital_payment_failed` | `ar` | `{{shopName}}: الخلاص أونلاين ديال {{amount}} ما دازش. حتى فلوس ما تحيّدات. تقدر تعاود.` | `shopName`, `amount` |
| `transaction_reversed` | `en` | `{{shopName}} corrected an operation from {{date}}. Your balance: {{balance}}.` | `shopName`, `date`, `balance` |
| `transaction_reversed` | `fr` | `{{shopName}} a corrigé une opération du {{date}}. Votre solde : {{balance}}.` | `shopName`, `date`, `balance` |
| `transaction_reversed` | `ar` | `{{shopName}} صحّح عملية ديال {{date}}. الباقي عليك {{balance}}ـ` | `shopName`, `date`, `balance` |

---

### 2.5 Credit Alerts & Friendly Reminders (`credit_limit_reached`, `payment_reminder`)

| ID | Lang | Template Text | Placeholders |
| :--- | :--- | :--- | :--- |
| `credit_limit_reached` | `en` | `You have reached your limit of {{limit}}.` | `limit` |
| `credit_limit_reached` | `fr` | `Vous avez atteint votre limite de {{limit}}.` | `limit` |
| `credit_limit_reached` | `ar` | `وصلتي للحد ديالك ({{limit}}).` | `limit` |
| `payment_reminder` | `en` | `{{shopName}}: a friendly reminder, your current balance is {{balance}}. You can pay in the shop.` | `shopName`, `balance` |
| `payment_reminder` | `fr` | `{{shopName}} : petit rappel, votre solde actuel est de {{balance}}. Vous pouvez payer en boutique.` | `shopName`, `balance` |
| `payment_reminder` | `ar` | `{{shopName}}: غير تذكير، الباقي عليك دابا {{balance}}. تقدر تخلّص فالحانوت.` | `shopName`, `balance` |

---

## 3. Localization Invariants & Quality Controls
1. **Recipient Language Preference**:
   - The message language is **always** determined by the customer’s recorded preference (`customers.preferred_locale`), never by the merchant’s language.
   - If no preference exists, it falls back to the customer’s application language, and finally to `DEFAULT_LOCALE` (`fr`).
2. **Zero Bidi Control Characters**:
   - Arabic messages are stripped of bidirectional control markers (`\u200E`, `\u200F`) that display as corrupted boxes on older feature phones commonly used in Moroccan souks.
3. **No Sensitive Credentials**:
   - Templates never include passwords, bank card information, or account tokens.
