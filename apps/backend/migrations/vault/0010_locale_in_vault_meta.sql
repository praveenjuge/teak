-- The account's language is a `vault_meta` key now: `locale`.
INSERT OR IGNORE INTO `vault_meta` (`key`, `value`) SELECT 'locale', `locale` FROM `user_preferences` ORDER BY `updated_at` DESC LIMIT 1;--> statement-breakpoint
DROP TABLE `user_preferences`;
