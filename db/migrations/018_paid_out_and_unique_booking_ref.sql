-- 018_paid_out_and_unique_booking_ref.sql
--
-- Phase 2 of docs/booking-lifecycle-and-payment-window.md (problems P7, P15).
--
-- 1. project_investors: when a matured line was paid out, how much, and the
--    bank reference. Written by the new admin action "Mark paid out", which
--    moves a payout-due line to `withdrawn`. Nothing could set `withdrawn`
--    before, so payout-due lines never left the payout queue.
--
-- 2. project_investment_bookings.booking_id: UNIQUE. The booking reference is
--    MAX(booking_id) + 1, read under locks on the booking's PROJECTS, so two
--    bookings in different projects at the same moment could get the same
--    reference. With the index the second insert fails and the route retries
--    with the next number. NULL stays allowed (and repeatable).
--    Checked first: no duplicate booking_id on staging or production
--    (2026-11-28/29). If one appears, this ALTER fails and changes nothing:
--    find it with
--      SELECT booking_id, COUNT(*) FROM project_investment_bookings
--       WHERE booking_id IS NOT NULL GROUP BY booking_id HAVING COUNT(*) > 1
--
-- SAFE TO RUN ON A LIVE DATABASE
--   Nullable columns; the index is on a small table.
--
-- APPLY (each step guarded; safe to re-run)
--   node db/migrate.mjs db/migrations/018_paid_out_and_unique_booking_ref.sql --dry-run
--   node db/migrate.mjs db/migrations/018_paid_out_and_unique_booking_ref.sql
--
-- NOTE: the runner splits on semicolons, so no text below contains one.

-- paid_out_at
SET @exists := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_investors' AND COLUMN_NAME = 'paid_out_at'
);
SET @sql := IF(
    @exists = 0,
    'ALTER TABLE `project_investors` ADD COLUMN `paid_out_at` DATE NULL AFTER `actual_profit_amount`',
    'SELECT ''paid_out_at already present, skipping'' AS note'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- paid_out_amount
SET @exists := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_investors' AND COLUMN_NAME = 'paid_out_amount'
);
SET @sql := IF(
    @exists = 0,
    'ALTER TABLE `project_investors` ADD COLUMN `paid_out_amount` DECIMAL(12, 2) NULL AFTER `paid_out_at`',
    'SELECT ''paid_out_amount already present, skipping'' AS note'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- paid_out_reference
SET @exists := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_investors' AND COLUMN_NAME = 'paid_out_reference'
);
SET @sql := IF(
    @exists = 0,
    'ALTER TABLE `project_investors` ADD COLUMN `paid_out_reference` VARCHAR(100) NULL AFTER `paid_out_amount`',
    'SELECT ''paid_out_reference already present, skipping'' AS note'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- unique booking reference
SET @exists := (
    SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_investment_bookings' AND INDEX_NAME = 'uq_booking_ref'
);
SET @sql := IF(
    @exists = 0,
    'ALTER TABLE `project_investment_bookings` ADD UNIQUE KEY `uq_booking_ref` (`booking_id`)',
    'SELECT ''uq_booking_ref already present, skipping'' AS note'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Verify
--   SHOW COLUMNS FROM project_investors WHERE Field LIKE 'paid_out%'
--   SHOW INDEX FROM project_investment_bookings WHERE Key_name = 'uq_booking_ref'
