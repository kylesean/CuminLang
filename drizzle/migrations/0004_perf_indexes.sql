CREATE INDEX IF NOT EXISTS `idx_dp_subtitle_timestamp_adjustment_subtitle_hash` ON `dp_subtitle_timestamp_adjustment` (`subtitle_hash`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_video_learning_clip_word_clip_key` ON `dp_video_learning_clip_word` (`clip_key`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_word_encounter_lower_lemma_created` ON `dp_word_encounter` (lower("lemma"), `created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_word_encounter_action_created` ON `dp_word_encounter` (`action`, `created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_words_source_status` ON `dp_words` (`source`, `status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_dp_topic_vector_model_video` ON `dp_topic_vector` (`model`, `video_id`);
