-- Phase 3: database-level guards for the running balance and reversals.
--
-- Chain rule (verified on every insert):
--   account_seq = 1                -> balance_after = effect
--   account_seq = n > 1            -> balance_after = balance_after(n-1) + effect
-- By induction, balance_after of the latest row equals the sum of all effects
-- of the account, so the cached balance can be checked in O(1).
CREATE OR REPLACE FUNCTION kredi_ledger_before_insert() RETURNS trigger AS $$
DECLARE
  prev_balance bigint;
  orig record;
BEGIN
  IF NEW.account_seq = 1 THEN
    prev_balance := 0;
  ELSE
    SELECT balance_after_minor INTO prev_balance
      FROM ledger_transactions
      WHERE account_id = NEW.account_id AND account_seq = NEW.account_seq - 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'KREDI_CHAIN_GAP: account % has no row with seq %', NEW.account_id, NEW.account_seq - 1
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF NEW.balance_after_minor <> prev_balance + NEW.effect_minor THEN
    RAISE EXCEPTION 'KREDI_CHAIN_BREAK: account % seq % balance_after % <> % + %',
      NEW.account_id, NEW.account_seq, NEW.balance_after_minor, prev_balance, NEW.effect_minor
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.type = 'reversal' THEN
    SELECT type, amount_minor, effect_minor INTO orig
      FROM ledger_transactions WHERE id = NEW.reverses_transaction_id;
    IF orig.type NOT IN ('credit', 'payment') THEN
      RAISE EXCEPTION 'KREDI_REVERSAL_TARGET: only credits and payments can be reversed'
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.effect_minor <> -orig.effect_minor OR NEW.amount_minor <> orig.amount_minor THEN
      RAISE EXCEPTION 'KREDI_REVERSAL_AMOUNT: a reversal must exactly negate the original'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  NEW.posted_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_chain
  BEFORE INSERT ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION kredi_ledger_before_insert();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kredi_reject_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'KREDI_IMMUTABLE: TRUNCATE on % is not allowed', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_truncate
  BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION kredi_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION kredi_reject_truncate();
--> statement-breakpoint
-- Cached balance must equal the balance after the latest chained row (O(1)).
CREATE OR REPLACE FUNCTION kredi_check_account_balance() RETURNS trigger AS $$
DECLARE
  latest bigint;
BEGIN
  SELECT balance_after_minor INTO latest
    FROM ledger_transactions
    WHERE account_id = NEW.id
    ORDER BY account_seq DESC
    LIMIT 1;
  IF COALESCE(latest, 0) <> NEW.balance_minor THEN
    RAISE EXCEPTION 'KREDI_BALANCE_MISMATCH: account % cached % ledger %', NEW.id, NEW.balance_minor, COALESCE(latest, 0)
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
