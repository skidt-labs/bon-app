ALTER TABLE "receipts" ADD COLUMN "pdf_path" text;--> statement-breakpoint
ALTER TABLE "receipts" ADD COLUMN "client_upload_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_client_upload_unique" ON "receipts" USING btree ("uploaded_by","client_upload_id");
