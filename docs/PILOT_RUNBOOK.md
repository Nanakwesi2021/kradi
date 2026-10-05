# KREDI MOROCCO — PILOT RUNBOOK (PHASE 9)

## 1. Overview & Audience

This runbook guides field agents, support engineers, and pilot coordinators through the operational procedure for onboarding Moroccan merchants onto KREDI, managing day-to-day operations, setting up shop hardware, troubleshooting offline sync, and providing white-glove merchant support.

---

## 2. Pre-Pilot Merchant Onboarding Checklist

Before visiting or activating a merchant:

### 2.1 Eligibility Verification
- [ ] Physical establishment exists in designated pilot zone (e.g. Casablanca Maârif, Derb Sultan, or Rabat Agdal).
- [ ] Active daily credit ledger (carnet) with at least 15 regular credit customers.
- [ ] Merchant possesses a smartphone running Android 8.0+ or iOS 14.0+ with mobile internet (Maroc Telecom, Inwi, or Orange).
- [ ] Valid Moroccan phone number capable of receiving SMS OTP codes (+212 6/7 XX XX XX XX).

### 2.2 Account & Shop Setup
1. **Merchant Account Creation**:
   - Access `https://pilot.kredi.ma/register` (or field agent onboarding portal).
   - Input merchant phone number and verify via 6-digit SMS OTP.
   - Set 6-digit secure PIN with biometric authentication (WebAuthn/FaceID/Fingerprint).
   - Select merchant preferred language: **Arabic (الدارجة/العربية)** or **French (Français)**.
2. **Shop Profile Configuration**:
   - Input legal/trade shop name (e.g., *Épicerie Al-Baraka / بقالة البركة*).
   - Assign address, neighborhood, city, and primary category (*Alimentation*, *Boucherie*, etc.).
   - Verify currency is locked to Moroccan Dirham (`MAD`, ISO 4217 minor units).
   - Timezone locked to `Africa/Casablanca`.
3. **Counter QR Code Kit**:
   - Generate shop customer pairing QR code from Merchant Settings.
   - Print durable counter stand sticker with laminated QR and clear Moroccan Darija instruction (*"سكانّي باش تشوف كريديك"*).
   - Verify counter QR scans cleanly into customer mobile browser.

---

## 3. Paper Carnet Migration (Initial Balance Loading)

To onboard existing credit books without bookkeeping disruption:

```
[ Traditional Paper Carnet ]
             │
             ▼
[ Field Agent & Merchant Review ] (Verify customer identity, phone & current net balance)
             │
             ▼
[ Create Customer Profile ] (Phone, Name, Language preference, Optional credit limit)
             │
             ▼
[ Post Migration Credit Entry ] (Description: "Solde initial carnet papier / الرصيد الأولي")
             │
             ▼
[ SMS Balance Confirmation Sent ] (Customer receives bilingual SMS with initial balance)
             │
             ▼
[ Paper Page Marked "KREDI" ] (Paper page marked with timestamp to prevent double counting)
```

**Security Rule**: Initial balance credits must strictly obey the double-entry ledger rules (`DR: Accounts Receivable, CR: Merchant Revenue/Settlement`). No balance may be set via direct database mutation.

---

## 4. Daily Pilot Merchant Operations

Field agents should ensure merchants follow the 4-step daily rhythm:

### 4.1 Morning Check-In
- Unlock app with biometric PIN.
- Verify status indicator is green (**"متصل / En ligne"**).
- Confirm today's opening outstanding credit balance matches yesterday's closing balance.

### 4.2 Recording Credit (`postCredit`)
1. Tap **"إضافة دين / Ajouter Crédit"** on merchant home screen.
2. Select customer from rapid search or recent customers list.
3. Enter amount in MAD (e.g., `45.00 MAD`).
4. Enter optional category or note (*"حليب وخبز / Lait & pain"*).
5. Confirm transaction. Ledger posts immediately; customer receives real-time SMS.

### 4.3 Recording Repayment (`postPayment`)
1. Tap **"تسجيل خلاص / Enregistrer Paiement"**.
2. Select customer and enter cash amount handed over.
3. Confirm payment. System immediately computes new reduced balance and issues electronic receipt.

### 4.4 End-of-Day Reconciliation
- Review **Daily Summary Report** (*Rapport Journalier*).
- Confirm total cash repayments collected during the day.
- Check offline queue: ensure zero pending operations remain unsynced.

---

## 5. Offline Operation & Field Troubleshooting

Moroccan neighbourhood shops frequently experience telecom cell congestion or dead zones inside thick concrete buildings.

### 5.1 Offline Mode Behaviour
- When network drops, the app switches instantly to **"غير متصل / Hors ligne"** indicator.
- Merchants can continue creating customers, posting credits, and recording cash repayments.
- Operations are encrypted and buffered into the local IndexedDB queue with deterministic UUIDv7 `operation_id` and client timestamps.

### 5.2 Reconnection & Sync Validation
1. When connectivity is restored, the background sync worker automatically executes sync batches (`/api/m/sync/drain`).
2. If sync does not trigger automatically within 60 seconds:
   - Tap the status banner -> tap **"مزامنة الآن / Synchroniser maintenant"**.
3. If an operation reports a conflict (e.g., credit limit exceeded due to concurrent device activity):
   - The conflict resolution engine creates a system review flag.
   - Ledger integrity is preserved; the merchant is prompted to review the account balance.

---

## 6. Staff Role Delegation & Security

Merchants with family members or clerks working shifts:
1. **Invite Clerk**: From *Shop Settings -> Staff*, invite clerk via Moroccan mobile number.
2. **Assign Role**:
   - `clerk`: Can search customers, post credits, and record cash payments. Cannot delete records, alter shop settings, or initiate refunds/reversals.
   - `manager`: Full daily operational permissions including issuing receipt reversals within 2 hours.
   - `owner`: Exclusive owner of shop profile, banking/payment setups, staff management, and pilot feedback.
3. **Device Revocation**: If a clerk's phone is lost or clerk departs, the merchant owner can instantly revoke the session from *Active Devices* tab.
