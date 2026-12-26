CREATE TABLE "profile_avatars" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"image" "bytea" NOT NULL,
	CONSTRAINT "profile_avatar_version_positive" CHECK ("profile_avatars"."version">0),
	CONSTRAINT "profile_avatar_image_size" CHECK (octet_length("profile_avatars"."image") BETWEEN 1 AND 131072)
);
--> statement-breakpoint
ALTER TABLE "profile_avatars" ADD CONSTRAINT "profile_avatars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;