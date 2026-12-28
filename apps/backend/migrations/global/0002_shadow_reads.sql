CREATE TABLE `shadow_accounts` (
	`teak_user_id` text PRIMARY KEY NOT NULL,
	`last_write_at` integer,
	`copy_started_at` integer,
	`copy_finished_at` integer,
	`copy_ok` integer,
	`copy_error` text
);
--> statement-breakpoint
CREATE TABLE `shadow_reads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`teak_user_id` text NOT NULL,
	`route` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`convex_status` integer NOT NULL,
	`teak_api_status` integer,
	`teak_api_ms` integer,
	`differences` text,
	`copy_started_at` integer,
	`last_write_at` integer
);
--> statement-breakpoint
CREATE INDEX `shadow_reads_at` ON `shadow_reads` (`at`);--> statement-breakpoint
CREATE INDEX `shadow_reads_outcome_at` ON `shadow_reads` (`outcome`,`at`);--> statement-breakpoint
CREATE INDEX `shadow_reads_route_at` ON `shadow_reads` (`route`,`at`);--> statement-breakpoint
CREATE INDEX `shadow_reads_user_at` ON `shadow_reads` (`teak_user_id`,`at`);