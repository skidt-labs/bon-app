ALTER TABLE "households" ADD COLUMN "auto_bestaetigen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "receipts" ADD COLUMN "auto_bestaetigt" boolean DEFAULT false NOT NULL;