import type { TemplateSet } from "./types";

export const fr: TemplateSet = {
  emailSubject: "{{shopName}} : votre compte KREDI",
  account_access_code: "Votre code KREDI : {{code}}. Ne le partagez avec personne, même pas la boutique.",
  customer_created: "{{shopName}} vous a ajouté à son carnet KREDI. Vous recevrez un message à chaque achat et paiement.",
  customer_created_link: "{{shopName}} vous a ajouté à son carnet KREDI. Consultez votre compte : {{url}}",
  credit_added: "{{shopName}}, {{when}} : achat de {{amount}} ajouté. Votre solde chez {{shopName}} est maintenant de {{balance}}. Réf. {{reference}}",
  credit_limit_reached: "Vous avez atteint votre limite de {{limit}}.",
  payment_recorded: "{{shopName}}, {{when}} : paiement de {{amount}} reçu. Il vous reste {{balance}}. Réf. {{reference}}",
  payment_settled: "{{shopName}}, {{when}} : paiement de {{amount}} reçu. Votre compte est soldé, merci ! Réf. {{reference}}",
  digital_payment_succeeded: "{{shopName}}, {{when}} : paiement en ligne de {{amount}} confirmé. Il vous reste {{balance}}. Réf. {{reference}}",
  digital_payment_failed: "{{shopName}} : votre paiement en ligne de {{amount}} n’a pas abouti. Aucun argent n’a été débité. Vous pouvez réessayer.",
  transaction_reversed: "{{shopName}} a corrigé une opération du {{date}}. Votre solde : {{balance}}.",
  payment_reminder: "{{shopName}} : petit rappel, votre solde actuel est de {{balance}}. Vous pouvez payer en boutique.",
};
