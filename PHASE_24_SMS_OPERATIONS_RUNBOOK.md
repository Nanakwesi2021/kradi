# KREDI MOROCCO — PHASE 24: SMS & PHONE VERIFICATION OPERATIONS RUNBOOK
**Generated:** October 2026  
**Status:** Operational Runbook  
**Target Systems:** SMS Gateway, OTP Service, Webhook Ingestion, Delivery Queue  

---

## 1. System Overview & SLO Targets

KREDI’s SMS gateway powers passwordless user authentication, phone possession verification, and essential merchant transactional receipts.

### Key Service Level Objectives (SLOs)
- **OTP Delivery Latency**: P95 < 5.0 seconds from request to carrier handset delivery.
- **SMS Gateway Availability**: 99.9% uptime for outbound dispatch.
- **Delivery Success Rate**: > 96.0% across all three Moroccan mobile networks (IAM, Orange, inwi).
- **Zero Financial Impact**: SMS outages must produce **0.0%** degradation or blockage of financial ledger operations.

---

## 2. Key Operational Metrics & Dashboard Health

Operators monitor the following health signals via administrative observability and structured logs:

1. **Queue Backlog**:
   - `SELECT count(*) FROM notifications WHERE status IN ('queued', 'retrying') AND next_attempt_at <= now();`
   - Normal: < 25 messages. Alert threshold: > 100 messages for > 5 minutes.
2. **Circuit Breaker Status**:
   - Key: `notify:sms:infobip` or `notify:sms:twilio`.
   - Closed: Normal. Open: Gateway failure threshold exceeded (trips after 5 consecutive failures; 60s cooldown).
3. **Delivery Receipts Ratio**:
   - Delivered vs Sent ratio over a sliding 1-hour window.
   - Normal: > 92%. Alert: < 80% (indicates downstream carrier degradation or handset filtering).
4. **Daily Volume Burn**:
   - Total SMS dispatched today vs daily safety budget (`DEFAULT_DAILY_SMS_BUDGET = 500`).

---

## 3. Incident Triage & Operational Playbooks

### Playbook 1: Provider Outage / Circuit Breaker Open
- **Symptoms**: Logs show `circuit_open` or `infobip_timeout`; `notifications.status` moving to `retrying` or `failed`.
- **Diagnostic Steps**:
  1. Inspect Infobip status dashboard (https://status.infobip.com).
  2. Check local network connectivity to `INFOBIP_BASE_URL`.
  3. Verify whether Moroccan telecom carriers (IAM / Orange / inwi) are experiencing regional outages.
- **Mitigation & Recovery**:
  1. If Infobip is confirmed down, execute **Automated Failover to Twilio**:
     ```bash
     # Update environment configuration in runtime:
     SMS_PROVIDER=twilio
     SMS_API_KEY=$TWILIO_ACCOUNT_SID
     SMS_API_SECRET=$TWILIO_AUTH_TOKEN
     ```
  2. Workers will immediately route retrying messages through Twilio.
  3. Once Infobip recovers, reset `SMS_PROVIDER=infobip`.

---

### Playbook 2: Suspected Toll Fraud / SMS Pumping Attack
- **Symptoms**: Sudden spike in `auth.otp_requested` audit events; elevated `RATE_LIMITED` occurrences.
- **Diagnostic Steps**:
  1. Query top requesting IPs and phone number ranges:
     ```sql
     SELECT bucket, count(*) FROM rate_limits 
     WHERE bucket LIKE 'otp:%' AND created_at > now() - interval '15 minutes'
     GROUP BY bucket ORDER BY count(*) DESC LIMIT 20;
     ```
  2. Check if a single IP subnet is rotating Moroccan numbers.
- **Mitigation & Recovery**:
  1. Temporarily ban abusive IP ranges at the WAF / Cloudflare reverse proxy level.
  2. If automated distributed abuse threatens SMS budget, activate the **Emergency Kill-Switch**:
     ```bash
     SMS_KILL_SWITCH=true
     ```
  3. The API will immediately return `SMS_UNAVAILABLE` without invoking the carrier gateway or racking up telecom fees.

---

### Playbook 3: Secret Rotation Procedure
When rotating provider credentials (`INFOBIP_API_KEY` or `SMS_WEBHOOK_SECRET`):
1. **Infobip API Key Rotation**:
   - Generate a secondary API key in the Infobip Customer Portal.
   - Deploy `INFOBIP_API_KEY=<new_key>` to staging, verify via `tests/phase24/`.
   - Update production environment variable `INFOBIP_API_KEY` and restart application tasks.
   - Revoke old API key in the Infobip portal after 15 minutes of stable traffic.
2. **Webhook Secret Rotation**:
   - Deploy new secret into `SMS_WEBHOOK_SECRET`.
   - Update the callback URL / signature secret in the Infobip webhook management console.

---

## 4. Moroccan Sender ID & Carrier Whitelisting Management

| Operator | Whitelist Verification Method | Lead Time | Fallback if Unapproved |
| :--- | :--- | :--- | :--- |
| **Maroc Telecom (IAM)** | Operator form + ICE & RC validation via Infobip. | 5–10 business days | International numeric sender or shared shortcode. |
| **Orange Maroc** | Carrier registry verification. | 3–7 business days | Domestic alphanumeric default or numeric route. |
| **inwi** | Operator submission. | 5–10 business days | Standard numeric sender ID. |

- *Operational Check*: Operators must monitor customer feedback in `admin/feedback` to ensure alphanumeric headers (`KREDI`) do not get rewritten as spam or random international numbers on low-cost carrier routes.
