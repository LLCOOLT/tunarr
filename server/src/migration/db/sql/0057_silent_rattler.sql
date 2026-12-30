CREATE TABLE `guide_mirror` (
	`uuid` text PRIMARY KEY NOT NULL,
	`channel_uuid` text NOT NULL,
	`source_uuid` text NOT NULL,
	`source_channel_id` text NOT NULL,
	`source_channel_name` text NOT NULL,
	`options` text NOT NULL,
	`listed_show_uuid` text,
	`last_synced_at` integer,
	`last_sync_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`channel_uuid`) REFERENCES `channel`(`uuid`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_uuid`) REFERENCES `guide_source`(`uuid`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `guide_mirror_channelUuid_unique` ON `guide_mirror` (`channel_uuid`);--> statement-breakpoint
CREATE INDEX `guide_mirror_source_uuid_index` ON `guide_mirror` (`source_uuid`);--> statement-breakpoint
CREATE TABLE `guide_source` (
	`uuid` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`config` text NOT NULL,
	`refresh_hours` integer DEFAULT 24 NOT NULL,
	`last_refreshed_at` integer,
	`last_refresh_error` text,
	`channel_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
