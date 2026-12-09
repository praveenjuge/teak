-- An import's source uploads through a file upload session that names its
-- job (`import_job_id`), so import_jobs no longer keeps its own multipart
-- state. An upload under way keeps its parts in a session of the same ID;
-- a job still waiting for R2 to start its upload fails.
ALTER TABLE `file_upload_sessions` ADD `import_job_id` text;--> statement-breakpoint
CREATE INDEX `file_upload_sessions_import_job` ON `file_upload_sessions` (`import_job_id`);--> statement-breakpoint
INSERT INTO `file_upload_sessions` (`id`, `creation_time`, `source_key`, `upload_id`, `file_name`, `file_size`, `file_type`, `file_last_modified`, `part_size`, `parts`, `status`, `expires_at`, `created_at`, `updated_at`, `import_job_id`) SELECT `id`, `creation_time`, `source_key`, `upload_id`, `file_name`, `file_size`, 'application/octet-stream', `file_last_modified`, 67108864, coalesce(`uploaded_parts`, '[]'), 'uploading', coalesce(`upload_expires_at`, `created_at` + 86400000), `created_at`, `updated_at`, `id` FROM `import_jobs` WHERE `status` = 'uploading' AND `upload_id` IS NOT NULL;--> statement-breakpoint
UPDATE `import_jobs` SET `status` = 'failed', `phase` = 'Import failed', `failure_class` = 'upload_setup_failed', `completion_claim` = NULL, `completed_at` = `updated_at` WHERE `status` = 'uploading' AND `upload_id` IS NULL;--> statement-breakpoint
DROP INDEX `import_jobs_status_upload_expires`;--> statement-breakpoint
ALTER TABLE `import_jobs` DROP COLUMN `upload_id`;--> statement-breakpoint
ALTER TABLE `import_jobs` DROP COLUMN `upload_expires_at`;--> statement-breakpoint
ALTER TABLE `import_jobs` DROP COLUMN `uploaded_parts`;
