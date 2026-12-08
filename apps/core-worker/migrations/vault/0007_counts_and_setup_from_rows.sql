-- Folder and plan card counts are counted from their rows now, and a
-- vault's setup is a `vault_meta` key: `setup_started_at`, kept while the
-- setup waits for its onboarding cards.
INSERT OR IGNORE INTO `vault_meta` (`key`, `value`) SELECT 'setup_started_at', CAST(min(`started_at`) AS TEXT) FROM `vault_setups` HAVING count(*) > 0;--> statement-breakpoint
DROP TABLE `folder_card_counts`;--> statement-breakpoint
DROP TABLE `user_card_usage`;--> statement-breakpoint
DROP TABLE `vault_setups`;
