CREATE TABLE `account_deletion_states` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`initiation_provider` text,
	`workos_user_id` text,
	`stage` integer,
	`local_consent_cursor` text,
	`writer_table` text,
	`writer_cursor` text,
	`writers_prepared` integer,
	`storage_progress` text,
	`workflow_id` text,
	`generation` integer,
	`next_attempt_at` integer,
	`failure_code` text
);
--> statement-breakpoint
CREATE INDEX `account_deletion_states_user` ON `account_deletion_states` (`user_id`);--> statement-breakpoint
CREATE INDEX `account_deletion_states_next_attempt` ON `account_deletion_states` (`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `account_storage_objects` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`export_job_id` text
);
--> statement-breakpoint
CREATE INDEX `account_storage_objects_user_key` ON `account_storage_objects` (`user_id`,`key`);--> statement-breakpoint
CREATE INDEX `account_storage_objects_key` ON `account_storage_objects` (`key`);--> statement-breakpoint
CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`hash` text NOT NULL,
	`lookup_prefix` text NOT NULL,
	`key_prefix` text NOT NULL,
	`type` text NOT NULL,
	`env` text NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`scopes` text NOT NULL,
	`tags` text NOT NULL,
	`status` text NOT NULL,
	`metadata` text,
	`remaining` integer,
	`expires_at` integer,
	`grace_period_end` integer,
	`rotated_from_id` text,
	`last_used_at` integer,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE INDEX `api_keys_lookup_prefix` ON `api_keys` (`lookup_prefix`);--> statement-breakpoint
CREATE INDEX `api_keys_owner_status` ON `api_keys` (`owner_id`,`status`);--> statement-breakpoint
CREATE INDEX `api_keys_owner_env_status` ON `api_keys` (`owner_id`,`env`,`status`);--> statement-breakpoint
CREATE TABLE `billing_customers` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`metadata` text
);
--> statement-breakpoint
CREATE INDEX `billing_customers_user` ON `billing_customers` (`user_id`);--> statement-breakpoint
CREATE TABLE `billing_products` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`modified_at` text,
	`name` text NOT NULL,
	`description` text,
	`recurring_interval` text,
	`is_recurring` integer NOT NULL,
	`is_archived` integer NOT NULL,
	`organization_id` text NOT NULL,
	`metadata` text,
	`prices` text NOT NULL,
	`benefits` text,
	`medias` text NOT NULL,
	`trial_interval` text,
	`trial_interval_count` text,
	`recurring_interval_count` text
);
--> statement-breakpoint
CREATE INDEX `billing_products_archived` ON `billing_products` (`is_archived`);--> statement-breakpoint
CREATE TABLE `billing_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`created_at` text NOT NULL,
	`modified_at` text,
	`amount` real,
	`currency` text,
	`recurring_interval` text,
	`status` text NOT NULL,
	`current_period_start` text NOT NULL,
	`current_period_end` text,
	`cancel_at_period_end` integer NOT NULL,
	`started_at` text,
	`ended_at` text,
	`product_id` text NOT NULL,
	`price_id` text,
	`checkout_id` text,
	`metadata` text NOT NULL,
	`customer_cancellation_reason` text,
	`customer_cancellation_comment` text,
	`discount_id` text,
	`canceled_at` text,
	`ends_at` text,
	`recurring_interval_count` integer,
	`trial_start` text,
	`trial_end` text,
	`seats` text,
	`custom_field_data` text
);
--> statement-breakpoint
CREATE INDEX `billing_subscriptions_customer` ON `billing_subscriptions` (`customer_id`);--> statement-breakpoint
CREATE INDEX `billing_subscriptions_customer_status` ON `billing_subscriptions` (`customer_id`,`status`);--> statement-breakpoint
CREATE INDEX `billing_subscriptions_customer_ended` ON `billing_subscriptions` (`customer_id`,`ended_at`);--> statement-breakpoint
CREATE TABLE `inbound_email_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_received_at` integer
);
--> statement-breakpoint
CREATE INDEX `inbound_email_settings_user` ON `inbound_email_settings` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`teak_user_id` text NOT NULL,
	`identity_origin` text,
	`email` text NOT NULL,
	`email_verified` integer NOT NULL,
	`workos_user_id` text,
	`workos_deleted_at` integer,
	`name` text,
	`deletion_started_at` integer,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `users_teak_user_id` ON `users` (`teak_user_id`);--> statement-breakpoint
CREATE INDEX `users_workos_user_id` ON `users` (`workos_user_id`);--> statement-breakpoint
CREATE INDEX `users_email` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `workos_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`consent_id` text NOT NULL,
	`user_id` text NOT NULL,
	`workos_user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`revoked_at` integer,
	`disconnect_completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `workos_consents_consent_id` ON `workos_consents` (`consent_id`);--> statement-breakpoint
CREATE INDEX `workos_consents_workos_user_client_disconnected` ON `workos_consents` (`workos_user_id`,`client_id`,`disconnect_completed_at`);--> statement-breakpoint
CREATE INDEX `workos_consents_user_first_seen` ON `workos_consents` (`user_id`,`first_seen_at`);--> statement-breakpoint
-- Rebuilt to add `creation_time` (NOT NULL needs a rebuild in SQLite) and make
-- `response_body` NOT NULL. Phase 8 left it empty; any row keeps its
-- `created_at` as its creation time.
CREATE TABLE `__new_api_idempotency_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`request_hash` text NOT NULL,
	`state` text NOT NULL,
	`lease_token` text,
	`response_status` integer NOT NULL,
	`response_body` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_api_idempotency_keys`("id", "creation_time", "user_id", "key_hash", "method", "path", "request_hash", "state", "lease_token", "response_status", "response_body", "expires_at", "created_at", "updated_at") SELECT "id", "created_at", "user_id", "key_hash", "method", "path", "request_hash", "state", "lease_token", "response_status", coalesce("response_body", 'null'), "expires_at", "created_at", "updated_at" FROM `api_idempotency_keys`;--> statement-breakpoint
DROP TABLE `api_idempotency_keys`;--> statement-breakpoint
ALTER TABLE `__new_api_idempotency_keys` RENAME TO `api_idempotency_keys`;--> statement-breakpoint
CREATE UNIQUE INDEX `api_idempotency_keys_user_key_hash` ON `api_idempotency_keys` (`user_id`,`key_hash`);--> statement-breakpoint
CREATE INDEX `api_idempotency_keys_expires_at` ON `api_idempotency_keys` (`expires_at`);