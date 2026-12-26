CREATE TABLE IF NOT EXISTS `dp_asr_cache` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`audio_fingerprint` text NOT NULL,
	`engine` text NOT NULL,
	`srt_content` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `uq_dp_asr_cache_fingerprint` ON `dp_asr_cache` (`audio_fingerprint`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_asr_cache_updated` ON `dp_asr_cache` (`updated_at`);
