CREATE TABLE `rate_limits` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`name` text NOT NULL,
	`limit_key` text,
	`value` real NOT NULL,
	`ts` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rate_limits_name_key` ON `rate_limits` (`name`,`limit_key`);--> statement-breakpoint
CREATE TABLE `workflow_dispatches` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`instance_id` text,
	`params` text,
	`object_keys` text,
	`state` text NOT NULL,
	`not_before` integer NOT NULL,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	`finished_at` integer,
	`attempts` integer,
	`card_id` text,
	`rev` integer,
	`reset` integer,
	`error` text,
	`last_reconciled_at` integer
);
--> statement-breakpoint
CREATE INDEX `workflow_dispatches_state_not_before` ON `workflow_dispatches` (`state`,`not_before`);--> statement-breakpoint
CREATE INDEX `workflow_dispatches_key_created` ON `workflow_dispatches` (`key`,`created_at`);--> statement-breakpoint
CREATE INDEX `workflow_dispatches_instance` ON `workflow_dispatches` (`instance_id`);