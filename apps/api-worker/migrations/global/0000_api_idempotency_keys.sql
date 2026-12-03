CREATE TABLE `api_idempotency_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`request_hash` text NOT NULL,
	`state` text NOT NULL,
	`lease_token` text,
	`response_status` integer NOT NULL,
	`response_body` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_idempotency_keys_user_key_hash` ON `api_idempotency_keys` (`user_id`,`key_hash`);--> statement-breakpoint
CREATE INDEX `api_idempotency_keys_expires_at` ON `api_idempotency_keys` (`expires_at`);