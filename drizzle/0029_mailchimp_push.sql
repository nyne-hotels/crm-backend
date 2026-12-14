-- The CRM's email list, pushed to the Mailchimp audience (MailchimpPushService).
--   mailchimp_pushes          – each address pushed or checked there, and what Mailchimp said
--   mailchimp_audience_syncs  – gains the last push run and its last failure
CREATE TABLE "mailchimp_pushes" (
	"list_id" text NOT NULL,
	"email" text NOT NULL,
	"contact_id" bigint,
	"on_list" boolean NOT NULL,
	"fields_hash" text,
	"action" text,
	"mailchimp_status" text,
	"pushed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"error_at" timestamp with time zone,
	CONSTRAINT "mailchimp_pushes_list_id_email_pk" PRIMARY KEY("list_id","email"),
	CONSTRAINT "mailchimp_pushes_action_check" CHECK ("mailchimp_pushes"."action" IN ('subscribed', 'updated', 'unsubscribed', 'archived', 'checked'))
);
--> statement-breakpoint
ALTER TABLE "mailchimp_audience_syncs" ADD COLUMN "pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailchimp_audience_syncs" ADD COLUMN "push_error" text;--> statement-breakpoint
ALTER TABLE "mailchimp_audience_syncs" ADD COLUMN "push_error_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mailchimp_pushes" ADD CONSTRAINT "mailchimp_pushes_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailchimp_pushes_contact_idx" ON "mailchimp_pushes" USING btree ("contact_id");