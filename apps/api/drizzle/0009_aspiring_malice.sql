ALTER TABLE "users" ADD COLUMN "bio" varchar(280) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "profile_revision" integer DEFAULT 0 NOT NULL;