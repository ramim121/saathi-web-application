-- 019_money_verifications.sql
--
-- How each booking's money was checked against outside evidence, for the
-- admin's investor report and booking page (owner request, 2026-12-02).
--
-- One row per check:
--   aspect   payment   the money for a booking arrived (bank statement, receipt)
--            rollover  the booking was paid with money carried over from an
--                      earlier booking
--            payout    a matured line's money left the company (to the investor)
--   result   verified  the evidence matches the recorded amount
--            partial   part of it matches (the evidence says what is missing)
--            not_found the evidence on file does not show the payment
--   method   bank_statement, receipt, rollover, owner
--   evidence one or two sentences an admin can check by hand
--   batch    which reconciliation wrote it, so a later run can replace its
--            own rows without touching others
--
-- Additive only: a new table, nothing existing changes.
--
-- APPLY (guarded; safe to re-run)
--   node db/migrate.mjs db/migrations/019_money_verifications.sql --dry-run
--   node db/migrate.mjs db/migrations/019_money_verifications.sql
--
-- NOTE: the runner splits on semicolons, so no text below contains one.

CREATE TABLE IF NOT EXISTS `money_verifications` (
    `id_money_verifications` INT NOT NULL AUTO_INCREMENT,
    `id_project_investment_bookings` INT NOT NULL,
    `id_project_investors` INT NULL,
    `aspect` ENUM('payment', 'rollover', 'payout') NOT NULL,
    `result` ENUM('verified', 'partial', 'not_found') NOT NULL,
    `method` ENUM('bank_statement', 'receipt', 'rollover', 'owner') NOT NULL,
    `amount` DECIMAL(12, 2) NULL,
    `evidence` VARCHAR(500) NOT NULL,
    `batch` VARCHAR(40) NOT NULL,
    `created_by` INT NULL,
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id_money_verifications`),
    KEY `idx_mv_booking` (`id_project_investment_bookings`),
    KEY `idx_mv_line` (`id_project_investors`),
    KEY `idx_mv_batch` (`batch`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
