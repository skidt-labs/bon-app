-- R2a (Entwurf 2026-12-07-haushalte-r2a): Verbindungen, Zuordnungen, Bon ohne Bild.
-- Rueckwaerts vertraeglich: nur neue Typen/Tabellen/Spalten (nullable) und zwei DROP NOT NULL.
-- ACHTUNG: der Migrator faehrt EINE Transaktion — der neue Wert receipt_status.eingang wird hier nur
-- angelegt und darf in dieser Datei nicht benutzt werden.
CREATE TYPE "public"."eingangs_modus" AS ENUM('direkt', 'fragen');--> statement-breakpoint
CREATE TYPE "public"."verbindung_status" AS ENUM('angefragt', 'verbunden');--> statement-breakpoint
CREATE TYPE "public"."zuordnung_status" AS ENUM('offen', 'angenommen', 'abgelehnt', 'zurueckgenommen');--> statement-breakpoint
ALTER TYPE "public"."receipt_status" ADD VALUE 'eingang';--> statement-breakpoint
CREATE TABLE "haushalt_verbindungen" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"von_household_id" uuid NOT NULL,
	"an_household_id" uuid NOT NULL,
	"status" "verbindung_status" DEFAULT 'angefragt' NOT NULL,
	"von_eingang" "eingangs_modus" DEFAULT 'direkt' NOT NULL,
	"an_eingang" "eingangs_modus" DEFAULT 'direkt' NOT NULL,
	"von_preise_teilen" boolean DEFAULT false NOT NULL,
	"an_preise_teilen" boolean DEFAULT false NOT NULL,
	"angefragt_von" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verbunden_am" timestamp with time zone,
	CONSTRAINT "haushalt_verbindungen_nicht_selbst" CHECK ("haushalt_verbindungen"."von_household_id" <> "haushalt_verbindungen"."an_household_id")
);
--> statement-breakpoint
CREATE TABLE "zuordnungen" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quelle_receipt_id" uuid,
	"von_household_id" uuid NOT NULL,
	"ziel_household_id" uuid NOT NULL,
	"ziel_receipt_id" uuid,
	"status" "zuordnung_status" DEFAULT 'offen' NOT NULL,
	"absender_user_id" uuid,
	"angefasst_am" timestamp with time zone,
	"gesehen_am" timestamp with time zone,
	"eigenstaendig_am" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zuordnungen_ziel_receipt_id_unique" UNIQUE("ziel_receipt_id")
);
--> statement-breakpoint
ALTER TABLE "receipts" ALTER COLUMN "image_path" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "receipts" ALTER COLUMN "thumb_path" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD COLUMN "fuer_household_id" uuid;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD COLUMN "zuordnung_id" uuid;--> statement-breakpoint
ALTER TABLE "receipts" ADD COLUMN "zuordnung_id" uuid;--> statement-breakpoint
ALTER TABLE "haushalt_verbindungen" ADD CONSTRAINT "haushalt_verbindungen_von_household_id_households_id_fk" FOREIGN KEY ("von_household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "haushalt_verbindungen" ADD CONSTRAINT "haushalt_verbindungen_an_household_id_households_id_fk" FOREIGN KEY ("an_household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "haushalt_verbindungen" ADD CONSTRAINT "haushalt_verbindungen_angefragt_von_users_id_fk" FOREIGN KEY ("angefragt_von") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zuordnungen" ADD CONSTRAINT "zuordnungen_quelle_receipt_id_receipts_id_fk" FOREIGN KEY ("quelle_receipt_id") REFERENCES "public"."receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zuordnungen" ADD CONSTRAINT "zuordnungen_von_household_id_households_id_fk" FOREIGN KEY ("von_household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zuordnungen" ADD CONSTRAINT "zuordnungen_ziel_household_id_households_id_fk" FOREIGN KEY ("ziel_household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zuordnungen" ADD CONSTRAINT "zuordnungen_ziel_receipt_id_receipts_id_fk" FOREIGN KEY ("ziel_receipt_id") REFERENCES "public"."receipts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zuordnungen" ADD CONSTRAINT "zuordnungen_absender_user_id_users_id_fk" FOREIGN KEY ("absender_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_fuer_household_id_households_id_fk" FOREIGN KEY ("fuer_household_id") REFERENCES "public"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_zuordnung_id_zuordnungen_id_fk" FOREIGN KEY ("zuordnung_id") REFERENCES "public"."zuordnungen"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_zuordnung_id_zuordnungen_id_fk" FOREIGN KEY ("zuordnung_id") REFERENCES "public"."zuordnungen"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Von Hand: das Paar ist in beide Richtungen eindeutig (A->B und B->A sind dieselbe Verbindung).
CREATE UNIQUE INDEX "haushalt_verbindungen_paar_unique" ON "haushalt_verbindungen" (least("von_household_id", "an_household_id"), greatest("von_household_id", "an_household_id"));
