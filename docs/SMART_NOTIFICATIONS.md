# Smart notifications (Phase 12 §8–§11, §52)

What is "smart" today is **when a reminder is suggested and whether it is allowed**, not the wording.

- **Recommendations** (`smart_reminders`, default on): customers with a balance, no payment for the policy's minimum days, and a reminder the policy would allow now. Shown to the merchant as one insight: "N customers have an outstanding balance. Consider sending a reminder." The merchant decides.
- **Automation** (`automated_reminders`, default off; shop opt-in): see AUTOMATION_ENGINE.md.
- **Policy** enforces consent (customer opt-out, shop rule), quiet hours in the shop's time zone, cooldown, 30-day maximum and channel availability (the existing channel logic: preferred channel only if configured, else SMS).
- **Wording**: the existing, reviewed reminder template in the customer's language (EN/FR/AR). **AI-generated message text is not enabled.** If it is introduced, it must pass the §11 rules (respectful, factual, no threats, deadlines, legal claims or penalties) through a fixed template with validated slots, never free text.
- **Timing / channel optimisation by a model**: **not implemented**. Quiet hours and cooldown are deterministic; a future model may only suggest within them.

Terminology is consistent with the UI and the SMS templates: credit = crédit = كريدي, payment = paiement = خلاص, reminder = rappel = تذكير, outstanding balance = solde à payer = باقي عليه.
