CREATE TABLE `card_embeddings` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`shard` integer,
	`namespace` text,
	`hash` text,
	`embedded_at` integer,
	`due_at` integer,
	`attempts` integer,
	`last_error` text,
	`pending_vector_delete_at` integer,
	`lease_until` integer
);
--> statement-breakpoint
CREATE INDEX `card_embeddings_card` ON `card_embeddings` (`card_id`);--> statement-breakpoint
CREATE INDEX `card_embeddings_due_at` ON `card_embeddings` (`due_at`);--> statement-breakpoint
CREATE TABLE `card_links` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`from_card_id` text NOT NULL,
	`to_card_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `card_links_from_to` ON `card_links` (`from_card_id`,`to_card_id`);--> statement-breakpoint
CREATE INDEX `card_links_to` ON `card_links` (`to_card_id`);--> statement-breakpoint
CREATE TABLE `card_search_documents` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`searchable_text` text NOT NULL,
	`ocr_text` text,
	`is_deleted` integer,
	`type` text NOT NULL,
	`is_favorited` integer,
	`is_archived` integer,
	`is_hidden` integer,
	`url_host` text,
	`source_updated_at` integer NOT NULL,
	`card_created_at` integer NOT NULL,
	`card_saved_at` integer NOT NULL,
	`card_creation_time` real NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_search_documents_id` ON `card_search_documents` (`id`);--> statement-breakpoint
CREATE INDEX `card_search_documents_card` ON `card_search_documents` (`card_id`);--> statement-breakpoint
CREATE TABLE `card_search_tag_sync_states` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`phase` text NOT NULL,
	`generation` integer NOT NULL,
	`sync_offset` integer NOT NULL,
	`pending` integer NOT NULL,
	`source_updated_at` integer,
	`user_id` text,
	`tags` text,
	`ai_tags` text,
	`is_deleted` integer,
	`type` text,
	`is_favorited` integer,
	`is_archived` integer,
	`card_created_at` integer,
	`card_saved_at` integer,
	`tag_counts_changed` integer,
	`tag_generation` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `card_search_tag_sync_states_card` ON `card_search_tag_sync_states` (`card_id`);--> statement-breakpoint
CREATE INDEX `card_search_tag_sync_states_pending` ON `card_search_tag_sync_states` (`pending`);--> statement-breakpoint
CREATE TABLE `card_search_tags` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`tag` text NOT NULL,
	`is_deleted` integer,
	`type` text NOT NULL,
	`is_favorited` integer,
	`is_archived` integer,
	`card_created_at` integer NOT NULL,
	`card_saved_at` integer NOT NULL,
	`source_updated_at` integer NOT NULL,
	`sync_generation` integer NOT NULL,
	`is_counted` integer,
	`label` text
);
--> statement-breakpoint
CREATE INDEX `card_search_tags_card_tag` ON `card_search_tags` (`card_id`,`tag`);--> statement-breakpoint
CREATE INDEX `card_search_tags_card_generation` ON `card_search_tags` (`card_id`,`sync_generation`);--> statement-breakpoint
CREATE INDEX `card_search_tags_tag_deleted_saved` ON `card_search_tags` (`tag`,`is_deleted`,`card_saved_at`,`card_id`);--> statement-breakpoint
CREATE INDEX `card_search_tags_tag_deleted_archived_saved` ON `card_search_tags` (`tag`,`is_deleted`,`is_archived`,`card_saved_at`,`card_id`);--> statement-breakpoint
CREATE INDEX `card_search_tags_tag_deleted_archived_type_saved` ON `card_search_tags` (`tag`,`is_deleted`,`is_archived`,`type`,`card_saved_at`,`card_id`);--> statement-breakpoint
CREATE INDEX `card_search_tags_tag_deleted_archived_favorited_saved` ON `card_search_tags` (`tag`,`is_deleted`,`is_archived`,`is_favorited`,`card_saved_at`,`card_id`);--> statement-breakpoint
CREATE INDEX `card_search_tags_tag_deleted_archived_type_favorited_saved` ON `card_search_tags` (`tag`,`is_deleted`,`is_archived`,`type`,`is_favorited`,`card_saved_at`,`card_id`);--> statement-breakpoint
CREATE TABLE `card_text_contents` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`source_key` text,
	`part` integer,
	`char_count` integer NOT NULL,
	`truncated` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_text_contents_id` ON `card_text_contents` (`id`);--> statement-breakpoint
CREATE INDEX `card_text_contents_card` ON `card_text_contents` (`card_id`);--> statement-breakpoint
CREATE INDEX `card_text_contents_kind` ON `card_text_contents` (`kind`);--> statement-breakpoint
CREATE TABLE `card_tombstones` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`card_id` text NOT NULL,
	`deleted_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `card_tombstones_deleted_at` ON `card_tombstones` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`content` text NOT NULL,
	`type` text NOT NULL,
	`url` text,
	`url_host` text,
	`url_key` text,
	`source_url` text,
	`source_title` text,
	`shuffle_key` real,
	`file_key` text,
	`thumbnail_key` text,
	`scrub_key` text,
	`workflow_artifact_keys` text,
	`preview_key` text,
	`tags` text,
	`notes` text,
	`is_favorited` integer,
	`pin_position` real,
	`is_deleted` integer,
	`deleted_at` integer,
	`is_archived` integer,
	`archived_at` integer,
	`completed_at` integer,
	`is_hidden` integer,
	`folder_ids` text,
	`metadata` text,
	`file_metadata` text,
	`metadata_status` text,
	`metadata_title` text,
	`metadata_title_edited` integer,
	`thumbnail_override` text,
	`previous_thumbnail_override` text,
	`thumbnail_change_id` text,
	`metadata_description` text,
	`ai_tags` text,
	`ai_summary` text,
	`ai_language` text,
	`ai_transcript_char_count` integer,
	`ai_transcript_preview` text,
	`ai_ocr_text` text,
	`ocr_checked_at` integer,
	`document_text_key` text,
	`page_archive` text,
	`pending_page_snapshot_key` text,
	`pending_page_snapshot_at` integer,
	`article` text,
	`has_highlights` integer,
	`highlight_count` integer,
	`has_extracted_text` integer,
	`extracted_text_char_count` integer,
	`visual_styles` text,
	`ai_backfill_attempts` integer,
	`ai_pending` integer,
	`colors` text,
	`color_hexes` text,
	`color_hues` text,
	`processing_status` text,
	`processing_rev` integer,
	`onboarding` text,
	`created_at` integer NOT NULL,
	`saved_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cards_created` ON `cards` (`created_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_saved` ON `cards` (`is_deleted`,`is_archived`,`saved_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_type_saved` ON `cards` (`is_deleted`,`is_archived`,`type`,`saved_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_favorited_saved` ON `cards` (`is_deleted`,`is_archived`,`is_favorited`,`saved_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_host_saved` ON `cards` (`is_deleted`,`is_archived`,`url_host`,`saved_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_shuffle` ON `cards` (`is_deleted`,`is_archived`,`shuffle_key`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_type_shuffle` ON `cards` (`is_deleted`,`is_archived`,`type`,`shuffle_key`);--> statement-breakpoint
CREATE INDEX `cards_deleted_archived_favorited_shuffle` ON `cards` (`is_deleted`,`is_archived`,`is_favorited`,`shuffle_key`);--> statement-breakpoint
CREATE INDEX `cards_pin_position` ON `cards` (`pin_position`);--> statement-breakpoint
CREATE INDEX `cards_deleted_saved` ON `cards` (`is_deleted`,`saved_at`);--> statement-breakpoint
CREATE INDEX `cards_deleted_deleted_at` ON `cards` (`is_deleted`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `cards_ai_pending_deleted_created` ON `cards` (`ai_pending`,`is_deleted`,`created_at`);--> statement-breakpoint
CREATE INDEX `cards_updated` ON `cards` (`updated_at`);--> statement-breakpoint
CREATE INDEX `cards_url_key_deleted` ON `cards` (`url_key`,`is_deleted`);--> statement-breakpoint
CREATE TABLE `highlights` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`card_id` text NOT NULL,
	`quote` text NOT NULL,
	`prefix` text,
	`suffix` text,
	`start_offset` integer,
	`end_offset` integer,
	`article_key` text,
	`note` text,
	`unanchored` integer,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `highlights_card_created` ON `highlights` (`card_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `link_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`outcome` text,
	`http_status` integer,
	`reason` text,
	`checked_at` integer,
	`checking_until` integer
);
--> statement-breakpoint
CREATE INDEX `link_checks_card` ON `link_checks` (`card_id`);--> statement-breakpoint
CREATE TABLE `linked_pdfs` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`source_card_id` text NOT NULL,
	`pdf_url` text NOT NULL,
	`status` text NOT NULL,
	`file_key` text NOT NULL,
	`claim_token` text NOT NULL,
	`card_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `linked_pdfs_source_card` ON `linked_pdfs` (`source_card_id`);--> statement-breakpoint
CREATE INDEX `linked_pdfs_card` ON `linked_pdfs` (`card_id`);--> statement-breakpoint
CREATE INDEX `linked_pdfs_status` ON `linked_pdfs` (`status`);--> statement-breakpoint
CREATE TABLE `export_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`status` text NOT NULL,
	`workflow_id` text,
	`cancel_requested` integer,
	`artifact_key` text,
	`artifact_bytes` integer,
	`card_count` integer,
	`files_included` integer,
	`files_omitted` integer,
	`processed_count` integer,
	`stage` text,
	`failure_class` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`quota_counted_at` integer,
	`expires_at` integer
);
--> statement-breakpoint
CREATE INDEX `export_jobs_created_at` ON `export_jobs` (`created_at`);--> statement-breakpoint
CREATE INDEX `export_jobs_status` ON `export_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `export_jobs_status_expires` ON `export_jobs` (`status`,`expires_at`);--> statement-breakpoint
CREATE TABLE `file_upload_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`identity_key` text,
	`teak_user_id` text,
	`source_key` text NOT NULL,
	`upload_id` text NOT NULL,
	`file_name` text NOT NULL,
	`file_size` integer NOT NULL,
	`file_type` text NOT NULL,
	`file_last_modified` integer NOT NULL,
	`part_size` integer NOT NULL,
	`parts` text NOT NULL,
	`completed_etag` text,
	`completed_size` integer,
	`status` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `file_upload_sessions_file` ON `file_upload_sessions` (`file_name`,`file_size`,`file_last_modified`);--> statement-breakpoint
CREATE INDEX `file_upload_sessions_source_key` ON `file_upload_sessions` (`source_key`);--> statement-breakpoint
CREATE INDEX `file_upload_sessions_expires_at` ON `file_upload_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `import_job_items` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`job_id` text NOT NULL,
	`user_id` text NOT NULL,
	`source_index` integer NOT NULL,
	`status` text NOT NULL,
	`type` text NOT NULL,
	`content` text NOT NULL,
	`url` text,
	`url_key` text,
	`tags` text,
	`notes` text,
	`is_favorited` integer,
	`is_archived` integer,
	`metadata_title` text,
	`folders` text,
	`colors` text,
	`imported_created_at` integer,
	`imported_saved_at` integer,
	`imported_completed_at` integer,
	`imported_pin_position` real,
	`file_path` text,
	`file_name` text,
	`file_size` integer,
	`mime_type` text,
	`duration` real,
	`width` integer,
	`height` integer,
	`extracted_file_key` text,
	`card_id` text,
	`failure_code` text,
	`failure_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `import_job_items_job_source` ON `import_job_items` (`job_id`,`source_index`);--> statement-breakpoint
CREATE INDEX `import_job_items_job_status_source` ON `import_job_items` (`job_id`,`status`,`source_index`);--> statement-breakpoint
CREATE TABLE `import_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`phase` text NOT NULL,
	`file_name` text NOT NULL,
	`file_size` integer NOT NULL,
	`file_last_modified` integer NOT NULL,
	`source_key` text NOT NULL,
	`source_etag` text,
	`upload_id` text,
	`upload_expires_at` integer,
	`uploaded_parts` text,
	`completion_claim` text,
	`workflow_id` text,
	`cancel_requested` integer,
	`parsed_count` integer NOT NULL,
	`processed_count` integer NOT NULL,
	`created_count` integer NOT NULL,
	`skipped_count` integer NOT NULL,
	`failed_count` integer NOT NULL,
	`report_key` text,
	`failure_class` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`staged_items` text
);
--> statement-breakpoint
CREATE INDEX `import_jobs_created_at` ON `import_jobs` (`created_at`);--> statement-breakpoint
CREATE INDEX `import_jobs_status` ON `import_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `import_jobs_status_upload_expires` ON `import_jobs` (`status`,`upload_expires_at`);--> statement-breakpoint
CREATE TABLE `inbound_email_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`message_key` text NOT NULL,
	`outcome` text NOT NULL,
	`card_ids` text NOT NULL,
	`created_at` integer NOT NULL,
	`pending_attachments` text
);
--> statement-breakpoint
CREATE INDEX `inbound_email_receipts_message_key` ON `inbound_email_receipts` (`message_key`);--> statement-breakpoint
CREATE INDEX `inbound_email_receipts_created_at` ON `inbound_email_receipts` (`created_at`);--> statement-breakpoint
CREATE TABLE `link_paste_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`urls` text NOT NULL,
	`total` integer NOT NULL,
	`omitted_over_limit` integer NOT NULL,
	`omitted_repeats` integer NOT NULL,
	`omitted_unsafe` integer NOT NULL,
	`next_index` integer NOT NULL,
	`created` integer NOT NULL,
	`resaved` integer NOT NULL,
	`failed` integer NOT NULL,
	`attempts` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `link_paste_jobs_status` ON `link_paste_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `link_paste_jobs_status_finished` ON `link_paste_jobs` (`status`,`finished_at`);--> statement-breakpoint
CREATE TABLE `folder_card_counts` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`folder_id` text NOT NULL,
	`user_id` text NOT NULL,
	`shard` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folder_card_counts_folder_shard` ON `folder_card_counts` (`folder_id`,`shard`);--> statement-breakpoint
CREATE TABLE `folder_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`folder_id` text NOT NULL,
	`card_id` text NOT NULL,
	`user_id` text NOT NULL,
	`is_deleted` integer,
	`is_archived` integer,
	`type` text NOT NULL,
	`card_created_at` integer NOT NULL,
	`card_saved_at` integer NOT NULL,
	`added_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folder_cards_folder_deleted_archived_saved` ON `folder_cards` (`folder_id`,`is_deleted`,`is_archived`,`card_saved_at`);--> statement-breakpoint
CREATE INDEX `folder_cards_folder_deleted_saved` ON `folder_cards` (`folder_id`,`is_deleted`,`card_saved_at`);--> statement-breakpoint
CREATE INDEX `folder_cards_card_folder` ON `folder_cards` (`card_id`,`folder_id`);--> statement-breakpoint
CREATE TABLE `folder_rule_applications` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`card_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`filed` integer,
	`tag_keys` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folder_rule_applications_card_folder` ON `folder_rule_applications` (`card_id`,`folder_id`);--> statement-breakpoint
CREATE INDEX `folder_rule_applications_folder` ON `folder_rule_applications` (`folder_id`);--> statement-breakpoint
CREATE TABLE `folder_rule_run_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`run_id` text NOT NULL,
	`user_id` text NOT NULL,
	`card_id` text NOT NULL,
	`filed` integer,
	`added_tags` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folder_rule_run_changes_run` ON `folder_rule_run_changes` (`run_id`);--> statement-breakpoint
CREATE INDEX `folder_rule_run_changes_card` ON `folder_rule_run_changes` (`card_id`);--> statement-breakpoint
CREATE TABLE `folder_rule_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`status` text NOT NULL,
	`phase` text NOT NULL,
	`cursor` text,
	`filed_count` integer NOT NULL,
	`tagged_count` integer NOT NULL,
	`changed_count` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folder_rule_runs_folder_created` ON `folder_rule_runs` (`folder_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `folder_rule_runs_expires_at` ON `folder_rule_runs` (`expires_at`);--> statement-breakpoint
CREATE TABLE `folders` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`color` text,
	`kind` text NOT NULL,
	`query` text,
	`auto_tags` text,
	`auto_file_query` text,
	`auto_file_paused` integer,
	`has_rules` integer,
	`rule_run_id` text,
	`deleting_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `folders_name_key` ON `folders` (`name_key`);--> statement-breakpoint
CREATE INDEX `folders_created_at` ON `folders` (`created_at`);--> statement-breakpoint
CREATE INDEX `folders_has_rules` ON `folders` (`has_rules`);--> statement-breakpoint
CREATE TABLE `search_relevance_results` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`scores` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `search_relevance_results_key` ON `search_relevance_results` (`key`);--> statement-breakpoint
CREATE INDEX `search_relevance_results_expires_at` ON `search_relevance_results` (`expires_at`);--> statement-breakpoint
CREATE TABLE `semantic_search_results` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`status` text,
	`ranking` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `semantic_search_results_key` ON `semantic_search_results` (`key`);--> statement-breakpoint
CREATE INDEX `semantic_search_results_expires_at` ON `semantic_search_results` (`expires_at`);--> statement-breakpoint
CREATE TABLE `tag_count_deltas` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`tag` text NOT NULL,
	`delta` integer NOT NULL,
	`label` text,
	`label_at` integer
);
--> statement-breakpoint
CREATE TABLE `tag_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`from_tag` text NOT NULL,
	`to_tag` text,
	`status` text NOT NULL,
	`total` integer NOT NULL,
	`processed` integer NOT NULL,
	`changed` integer NOT NULL,
	`cursor` text,
	`pass` integer,
	`pass_changed` integer,
	`sync_waits` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `tag_operations_status` ON `tag_operations` (`status`);--> statement-breakpoint
CREATE INDEX `tag_operations_created_at` ON `tag_operations` (`created_at`);--> statement-breakpoint
CREATE TABLE `tag_summary_refreshes` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`due_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_card_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`active_card_count` integer NOT NULL,
	`is_count_exact` integer,
	`is_saturated` integer NOT NULL,
	`shard_version` integer,
	`sharded_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_card_usage_shards` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`shard` integer NOT NULL,
	`active_card_count` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `user_card_usage_shards_shard` ON `user_card_usage_shards` (`shard`);--> statement-breakpoint
CREATE TABLE `user_preferences` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`locale` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_tag_counts` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`tag` text NOT NULL,
	`count` integer NOT NULL,
	`label` text,
	`label_at` integer
);
--> statement-breakpoint
CREATE INDEX `user_tag_counts_tag` ON `user_tag_counts` (`tag`);--> statement-breakpoint
CREATE TABLE `user_tag_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`items` text NOT NULL,
	`is_complete` integer NOT NULL,
	`computed_at` integer NOT NULL,
	`refreshing_since` integer
);
--> statement-breakpoint
CREATE TABLE `vault_setups` (
	`id` text PRIMARY KEY NOT NULL,
	`creation_time` real NOT NULL,
	`user_id` text NOT NULL,
	`started_at` integer NOT NULL
);
