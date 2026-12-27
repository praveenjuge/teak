-- The card a file on its way up becomes: what the app sent with the upload
-- (`card`), so the backend makes the card once the file lands, and the card it
-- made (`card_id`), so the same upload never makes two.
CREATE TABLE `pending_file_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`source_key` text NOT NULL,
	`save_id` text,
	`file_name` text NOT NULL,
	`file_size` integer NOT NULL,
	`file_type` text NOT NULL,
	`card` text NOT NULL,
	`source` text NOT NULL,
	`card_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_file_cards_source_key` ON `pending_file_cards` (`source_key`);
--> statement-breakpoint
CREATE INDEX `pending_file_cards_save_id` ON `pending_file_cards` (`save_id`);
--> statement-breakpoint
CREATE INDEX `pending_file_cards_expires_at` ON `pending_file_cards` (`expires_at`);
