-- When a link's page was confirmed gone, and when the background check
-- (background/links/linkSweep.ts) last looked at it. Both start empty.
ALTER TABLE `cards` ADD `gone_at` integer;--> statement-breakpoint
ALTER TABLE `link_checks` ADD `swept_at` integer;
