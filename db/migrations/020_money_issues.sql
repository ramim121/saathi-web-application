-- 020_money_issues.sql
--
-- Money questions an admin still has to resolve (owner request, 2026-12-02):
-- a payment the evidence does not show, a profit with no payout found, a bank
-- entry that matches no booking, a wrong bank account. Shown in the investor
-- report as "To resolve" until an admin marks the issue resolved, with a note
-- saying what was done.
--
-- An issue can belong to an investor, a booking and one of its lines, or to
-- none of them (a bank entry that matches no booking).
--
-- `issue_key` makes an import repeatable: importing the same key again does
-- not create a second row, and never reopens one an admin resolved.
--
-- Additive only: a new table.
--
-- APPLY (guarded; safe to re-run)
--   node db/migrate.mjs db/migrations/020_money_issues.sql --dry-run
--   node db/migrate.mjs db/migrations/020_money_issues.sql
--
-- NOTE: the runner splits on semicolons, so no text below contains one.

CREATE TABLE IF NOT EXISTS `money_issues` (
    `id_money_issues` INT NOT NULL AUTO_INCREMENT,
    `issue_key` VARCHAR(80) NOT NULL,
    `id_users` INT NULL,
    `id_project_investment_bookings` INT NULL,
    `id_project_investors` INT NULL,
    `kind` ENUM('payment', 'payout', 'profit', 'account', 'bank_entry', 'accounting') NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `detail` VARCHAR(1000) NOT NULL,
    `needed` VARCHAR(500) NOT NULL,
    `status` ENUM('open', 'resolved') NOT NULL DEFAULT 'open',
    `resolution` VARCHAR(500) NULL,
    `resolved_by` INT NULL,
    `resolved_at` DATETIME NULL,
    `batch` VARCHAR(40) NULL,
    `created_by` INT NULL,
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id_money_issues`),
    UNIQUE KEY `uq_money_issue_key` (`issue_key`),
    KEY `idx_mi_user` (`id_users`),
    KEY `idx_mi_booking` (`id_project_investment_bookings`),
    KEY `idx_mi_status` (`status`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
