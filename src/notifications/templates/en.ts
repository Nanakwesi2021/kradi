import type { TemplateSet } from "./types";

export const en: TemplateSet = {
  emailSubject: "{{shopName}}: your KREDI account",
  account_access_code: "Your KREDI code: {{code}}. Do not share it with anyone, not even the shop.",
  customer_created: "{{shopName}} added you to their KREDI credit book. You will get a message for every purchase and payment.",
  customer_created_link: "{{shopName}} added you to their KREDI credit book. See your account: {{url}}",
  credit_added: "{{shopName}}, {{when}}: purchase of {{amount}} added. Your balance with {{shopName}} is now {{balance}}. Ref. {{reference}}",
  credit_limit_reached: "You have reached your limit of {{limit}}.",
  payment_recorded: "{{shopName}}, {{when}}: payment of {{amount}} received. You still owe {{balance}}. Ref. {{reference}}",
  payment_settled: "{{shopName}}, {{when}}: payment of {{amount}} received. Your account is paid off, thank you! Ref. {{reference}}",
  digital_payment_succeeded: "{{shopName}}, {{when}}: online payment of {{amount}} confirmed. You still owe {{balance}}. Ref. {{reference}}",
  digital_payment_failed: "{{shopName}}: your online payment of {{amount}} did not go through. No money was taken. You can try again.",
  transaction_reversed: "{{shopName}} corrected an operation from {{date}}. Your balance: {{balance}}.",
  payment_reminder: "{{shopName}}: a friendly reminder, your current balance is {{balance}}. You can pay in the shop.",
};
