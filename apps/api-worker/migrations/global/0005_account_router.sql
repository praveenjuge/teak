CREATE TABLE `account_move_steps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`move_id` text NOT NULL,
	`step` text NOT NULL,
	`outcome` text NOT NULL,
	`detail` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `account_move_steps_move` ON `account_move_steps` (`move_id`,`id`);--> statement-breakpoint
CREATE TABLE `account_moves` (
	`id` text PRIMARY KEY NOT NULL,
	`teak_user_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`heartbeat_at` integer NOT NULL,
	`finished_at` integer,
	`outcome` text NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE INDEX `account_moves_user_started` ON `account_moves` (`teak_user_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`teak_user_id` text PRIMARY KEY NOT NULL,
	`workos_user_id` text,
	`backend` text NOT NULL,
	`move_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_workos_user` ON `accounts` (`workos_user_id`);--> statement-breakpoint
CREATE INDEX `accounts_backend` ON `accounts` (`backend`);--> statement-breakpoint
CREATE INDEX `api_keys_hash` ON `api_keys` (`hash`);