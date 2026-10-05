-- Append-only enforcement for financial and audit records (master spec §11.1, §24).
-- Corrections are new reversal rows; history is never rewritten.
CREATE OR REPLACE FUNCTION kredi_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'KREDI_IMMUTABLE: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_immutable
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();
--> statement-breakpoint
-- The cached balance must always equal the sum of posted ledger effects.
-- Checked at commit time so the ledger service can insert then update.
CREATE OR REPLACE FUNCTION kredi_check_account_balance() RETURNS trigger AS $$
DECLARE
  ledger_sum bigint;
BEGIN
  SELECT COALESCE(SUM(effect_minor), 0) INTO ledger_sum
    FROM ledger_transactions WHERE account_id = NEW.id AND status = 'posted';
  IF ledger_sum <> NEW.balance_minor THEN
    RAISE EXCEPTION 'KREDI_BALANCE_MISMATCH: account % cached % ledger %', NEW.id, NEW.balance_minor, ledger_sum
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER customer_accounts_balance_matches_ledger
  AFTER INSERT OR UPDATE OF balance_minor ON customer_accounts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION kredi_check_account_balance();
