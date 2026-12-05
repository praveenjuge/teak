CREATE TABLE `sweep_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tasks` text NOT NULL,
	`started_at` integer NOT NULL,
	`enqueued` integer NOT NULL,
	`done` integer NOT NULL,
	`failed` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `sweep_runs_started` ON `sweep_runs` (`started_at`);