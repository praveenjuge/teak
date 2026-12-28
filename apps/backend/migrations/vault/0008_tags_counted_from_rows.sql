-- Tags are counted from their tag rows as they are read, and a card's tag
-- rows are written with the card. The summary's time stays as
-- `tags_changed_at` in vault_meta; tag rows of cards that are gone, older
-- generations a sync left behind, and repeats go.
INSERT OR REPLACE INTO `vault_meta` (`key`, `value`) SELECT 'tags_changed_at', CAST(max(`computed_at`) AS TEXT) FROM `user_tag_summaries` HAVING count(*) > 0;--> statement-breakpoint
DELETE FROM `card_search_tags` WHERE `card_id` NOT IN (SELECT `id` FROM `cards`);--> statement-breakpoint
DELETE FROM `card_search_tags` WHERE EXISTS (SELECT 1 FROM `card_search_tag_sync_states` s WHERE s.`card_id` = `card_search_tags`.`card_id` AND s.`phase` = 'complete' AND `card_search_tags`.`sync_generation` < s.`tag_generation`);--> statement-breakpoint
DELETE FROM `card_search_tags` WHERE `rowid` NOT IN (SELECT min(`rowid`) FROM `card_search_tags` GROUP BY `card_id`, `tag`);--> statement-breakpoint
DROP TABLE `card_search_tag_sync_states`;--> statement-breakpoint
DROP TABLE `tag_count_deltas`;--> statement-breakpoint
DROP TABLE `tag_summary_refreshes`;--> statement-breakpoint
DROP TABLE `user_tag_counts`;--> statement-breakpoint
DROP TABLE `user_tag_summaries`;--> statement-breakpoint
DROP INDEX `card_search_tags_card_generation`;--> statement-breakpoint
ALTER TABLE `card_search_tags` DROP COLUMN `sync_generation`;--> statement-breakpoint
ALTER TABLE `card_search_tags` DROP COLUMN `is_counted`;--> statement-breakpoint
ALTER TABLE `tag_operations` DROP COLUMN `sync_waits`;