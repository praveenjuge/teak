-- One count row per folder and one usage row, each counted again from the
-- rows it counts: a folder's cards out of Archive and Trash, and the cards
-- out of Trash.
DELETE FROM `folder_card_counts` WHERE `rowid` NOT IN (SELECT min(`rowid`) FROM `folder_card_counts` GROUP BY `folder_id`);--> statement-breakpoint
UPDATE `folder_card_counts` SET `count` = (SELECT count(*) FROM `folder_cards` WHERE `folder_cards`.`folder_id` = `folder_card_counts`.`folder_id` AND coalesce(`folder_cards`.`is_deleted`, 0) = 0 AND coalesce(`folder_cards`.`is_archived`, 0) = 0);--> statement-breakpoint
DROP INDEX `folder_card_counts_folder_shard`;--> statement-breakpoint
CREATE UNIQUE INDEX `folder_card_counts_folder` ON `folder_card_counts` (`folder_id`);--> statement-breakpoint
ALTER TABLE `folder_card_counts` DROP COLUMN `shard`;--> statement-breakpoint
DELETE FROM `user_card_usage` WHERE `rowid` NOT IN (SELECT min(`rowid`) FROM `user_card_usage`);--> statement-breakpoint
UPDATE `user_card_usage` SET `active_card_count` = (SELECT count(*) FROM `cards` WHERE coalesce(`cards`.`is_deleted`, 0) = 0);--> statement-breakpoint
ALTER TABLE `user_card_usage` DROP COLUMN `is_count_exact`;--> statement-breakpoint
ALTER TABLE `user_card_usage` DROP COLUMN `is_saturated`;--> statement-breakpoint
ALTER TABLE `user_card_usage` DROP COLUMN `shard_version`;--> statement-breakpoint
ALTER TABLE `user_card_usage` DROP COLUMN `sharded_at`;--> statement-breakpoint
DROP TABLE `user_card_usage_shards`;
