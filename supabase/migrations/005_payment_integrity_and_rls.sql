-- =============================================================================
-- MIGRATION: Payment integrity and row level security
-- =============================================================================
-- Run this by hand in the Supabase SQL Editor. It is safe to run more than once.
-- Re-running schema.sql or migrations 001-003 brings the open policies back, so run this last.
--
-- Before running: SUPABASE_SERVICE_ROLE_KEY on the server must be the real service
-- role key. With the anon key there instead, the app loses all database access.
--
-- Rollback: DROP INDEX idx_payment_references_completed_tx; then re-create the policies
-- from schema.sql and 001-003 and GRANT EXECUTE on the functions below TO PUBLIC.

-- =============================================================================
-- ROW LEVEL SECURITY
-- =============================================================================
-- The app reads and writes only from the server with the service role, which
-- bypasses RLS. With no policy left, the public anon key can do nothing.

BEGIN;

ALTER TABLE IF EXISTS users ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS daily_puzzles ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS game_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS daily_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS reveal_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS referral_earnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS payment_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS extra_life_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS notification_schedule ENABLE ROW LEVEL SECURITY;

-- schema.sql
DROP POLICY IF EXISTS "Users can read own data" ON users;
DROP POLICY IF EXISTS "Puzzles are readable" ON daily_puzzles;
DROP POLICY IF EXISTS "Users can read own entries" ON game_entries;
DROP POLICY IF EXISTS "Service role can insert entries" ON game_entries;
DROP POLICY IF EXISTS "Service role can update entries" ON game_entries;
DROP POLICY IF EXISTS "Results are public" ON daily_results;
DROP POLICY IF EXISTS "Users can read own reveals" ON reveal_transactions;
DROP POLICY IF EXISTS "Service role can insert reveals" ON reveal_transactions;
DROP POLICY IF EXISTS "Users can read own referral earnings" ON referral_earnings;
DROP POLICY IF EXISTS "Service role can insert referral earnings" ON referral_earnings;
DROP POLICY IF EXISTS "Service role can update referral earnings" ON referral_earnings;

-- 001_add_notifications.sql
DROP POLICY IF EXISTS "Users can read own notifications" ON notifications;
DROP POLICY IF EXISTS "Service role can insert notifications" ON notifications;
DROP POLICY IF EXISTS "Service role can update notifications" ON notifications;
DROP POLICY IF EXISTS "Templates are readable" ON notification_templates;
DROP POLICY IF EXISTS "Service role can manage templates" ON notification_templates;
DROP POLICY IF EXISTS "Schedule is readable by service" ON notification_schedule;
DROP POLICY IF EXISTS "Service role can manage schedule" ON notification_schedule;

-- 002_add_payment_references.sql
DROP POLICY IF EXISTS "Service role can read payment references" ON payment_references;
DROP POLICY IF EXISTS "Service role can insert payment references" ON payment_references;
DROP POLICY IF EXISTS "Service role can update payment references" ON payment_references;

-- 003_add_mistakes_tracking.sql
DROP POLICY IF EXISTS "Users can read own extra life transactions" ON extra_life_transactions;
DROP POLICY IF EXISTS "Service role can insert extra life transactions" ON extra_life_transactions;

-- Functions that write data
DO $$
DECLARE
  signature TEXT;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.record_mistake(uuid)',
    'public.add_extra_life(uuid)',
    'public.increment_referral_earnings(uuid, numeric)',
    'public.cleanup_expired_payment_references()',
    'public.record_notification_sent(uuid, text)'
  ] LOOP
    IF to_regprocedure(signature) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', signature);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', signature);
    END IF;
  END LOOP;
END $$;

COMMIT;

-- =============================================================================
-- ONE COMPLETED PAYMENT PER TRANSACTION
-- =============================================================================
-- Fails if a transaction was already used by several references. Find those with:
--
-- SELECT transaction_id, COUNT(*), ARRAY_AGG(reference ORDER BY created_at), ARRAY_AGG(user_id ORDER BY created_at)
-- FROM payment_references
-- WHERE status = 'completed' AND transaction_id IS NOT NULL
-- GROUP BY transaction_id
-- HAVING COUNT(*) > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_references_completed_tx
  ON payment_references(transaction_id)
  WHERE status = 'completed';
