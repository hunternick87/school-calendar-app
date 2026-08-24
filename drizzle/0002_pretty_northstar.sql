CREATE TABLE `class_schedule_share` (
	`ownerId` text NOT NULL,
	`viewerId` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`ownerId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`viewerId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `class_schedule_share_owner_viewer_unique` ON `class_schedule_share` (`ownerId`,`viewerId`);