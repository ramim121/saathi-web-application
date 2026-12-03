-- 021_project_promotions.sql
--
-- Project promotions sent as app push (owner request, 2026-12-03): one open
-- project a week goes to every investor who has the app, and an admin can
-- promote any open project from the Notifications page. Tapping the push opens
-- that project in the app.
--
-- One row per send: what was sent, to how many, and what Firebase answered.
-- The weekly job takes the open project promoted least recently, so the rows
-- are also the rotation, and a weekly row in the last six days stops a second
-- weekly send.
--
-- Additive only: a new table.
--
-- APPLY (guarded, safe to re-run)
--   node db/migrate.mjs db/migrations/021_project_promotions.sql --dry-run
--   node db/migrate.mjs db/migrations/021_project_promotions.sql
--
-- NOTE: the runner splits on semicolons, so no text below contains one.

CREATE TABLE IF NOT EXISTS `project_promotions` (
    `id_project_promotions` INT NOT NULL AUTO_INCREMENT,
    `id_projects` INT NOT NULL,
    `source` ENUM('weekly', 'admin') NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `body` VARCHAR(400) NOT NULL,
    `image_url` VARCHAR(500) NULL,
    `audience_users` INT NOT NULL DEFAULT 0,
    `devices` INT NOT NULL DEFAULT 0,
    `sent` INT NOT NULL DEFAULT 0,
    `failed` INT NOT NULL DEFAULT 0,
    `removed_tokens` INT NOT NULL DEFAULT 0,
    `held` INT NOT NULL DEFAULT 0,
    `status` ENUM('sending', 'sent', 'failed') NOT NULL DEFAULT 'sending',
    `error` VARCHAR(250) NULL,
    `created_by` INT NULL,
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `finished_at` TIMESTAMP NULL,
    PRIMARY KEY (`id_project_promotions`),
    KEY `idx_pp_project` (`id_projects`, `created_at`),
    KEY `idx_pp_source` (`source`, `created_at`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci
