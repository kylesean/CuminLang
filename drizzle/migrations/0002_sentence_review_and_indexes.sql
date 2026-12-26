ALTER TABLE `dp_saved_sentence` ADD COLUMN `review_state` text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `due_at` text;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `review_reps` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `review_lapses` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `review_stability` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `review_difficulty` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `last_review_at` text;--> statement-breakpoint
ALTER TABLE `dp_saved_sentence` ADD COLUMN `last_rating` text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_saved_sentence_due` ON `dp_saved_sentence` (`due_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_task_status_updated` ON `dp_task` (`status`, `updated_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_watch_history_type_updated` ON `dp_watch_history` (`project_type`, `updated_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_watch_history_srt_file` ON `dp_watch_history` (`srt_file`);
