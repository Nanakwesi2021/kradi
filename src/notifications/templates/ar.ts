import type { TemplateSet } from "./types";

/** Darija in Arabic script, like the app (to be reviewed by native speakers, Q-04). */
export const ar: TemplateSet = {
  emailSubject: "{{shopName}}: الحساب ديالك ف KREDI",
  account_access_code: "الكود ديالك ف KREDI: {{code}}. ما تعطيه لحتى واحد، حتى للحانوت.",
  customer_created: "{{shopName}} زادك فالكناش ديالو ف KREDI. غادي توصلك رسالة مع كل شرا وكل خلاص.",
  customer_created_link: "{{shopName}} زادك فالكناش ديالو ف KREDI. شوف الحساب ديالك: {{url}}",
  credit_added: "{{shopName}}، {{when}}: تزاد شرا ديال {{amount}}. الباقي عليك عند {{shopName}} دابا {{balance}}. المرجع {{reference}}",
  credit_limit_reached: "وصلتي للحد ديالك ({{limit}}).",
  payment_recorded: "{{shopName}}، {{when}}: توصلنا بالخلاص ديالك {{amount}}. باقي عليك {{balance}}. المرجع {{reference}}",
  payment_settled: "{{shopName}}، {{when}}: توصلنا بالخلاص ديالك {{amount}}. الحساب ديالك مخلّص، شكرا! المرجع {{reference}}",
  digital_payment_succeeded: "{{shopName}}، {{when}}: الخلاص أونلاين ديال {{amount}} تأكّد. باقي عليك {{balance}}. المرجع {{reference}}",
  digital_payment_failed: "{{shopName}}: الخلاص أونلاين ديال {{amount}} ما دازش. حتى فلوس ما تحيّدات. تقدر تعاود.",
  transaction_reversed: "{{shopName}} صحّح عملية ديال {{date}}. الباقي عليك {{balance}}.",
  payment_reminder: "{{shopName}}: غير تذكير، الباقي عليك دابا {{balance}}. تقدر تخلّص فالحانوت.",
};
