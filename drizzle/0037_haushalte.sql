-- Haushalte Release 1 (0.16.0, Entwurf docs/superpowers/specs/2026-12-04-haushalte-design.md).
-- Von drizzle-kit erzeugt und an zwei Stellen von Hand umgebaut, dazu Daten am Ende.
--
-- 1. Rollen-Enum NEU anlegen statt `ALTER TYPE ... ADD VALUE`: der drizzle-Migrator faehrt
--    alle offenen Migrationen in EINER Transaktion, und ein mit ADD VALUE angelegter Wert
--    ist vor dem Commit nicht verwendbar ("unsafe use of new value"). Bestehende
--    Verwalter werden dabei Besitzer (Entscheidung 03.12.2026: ein Haushalt hat zwei Besitzer;
--    jeder andere Verwalter ist heute der einzige Mensch seines Haushalts).
-- 2. product_aliases.household_id in drei Schritten (nullable, aus dem Produkt fuellen,
--    NOT NULL) statt sofort NOT NULL — bestehende Regeln haetten sonst keinen Wert.
--
-- Rueckwaerts: die laufende 0.15.0 liest weiter alles, was sie kennt. Nur ihr Lernen
-- (kategorien/lernen.ts) scheitert bis zum Neustart leise (try/catch, Log), weil die alte
-- Eindeutigkeit (merchant_id, raw_text_normalized) und der Insert ohne household_id nicht
-- mehr passen.

ALTER TYPE "public"."rolle" RENAME TO "rolle_alt";--> statement-breakpoint
CREATE TYPE "public"."rolle" AS ENUM('besitzer', 'verwalter', 'mitglied', 'bon_scanner');--> statement-breakpoint
ALTER TABLE "household_members" ALTER COLUMN "rolle" TYPE "public"."rolle"
  USING (CASE "rolle"::text WHEN 'verwalter' THEN 'besitzer' ELSE "rolle"::text END)::"public"."rolle";--> statement-breakpoint
ALTER TABLE "einladungen" ALTER COLUMN "rolle" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "einladungen" ALTER COLUMN "rolle" TYPE "public"."rolle" USING "rolle"::text::"public"."rolle";--> statement-breakpoint
ALTER TABLE "einladungen" ALTER COLUMN "rolle" SET DEFAULT 'mitglied';--> statement-breakpoint
DROP TYPE "public"."rolle_alt";--> statement-breakpoint
ALTER TABLE "household_members" DROP CONSTRAINT "household_members_user_id_unique";--> statement-breakpoint
ALTER TABLE "household_members" ADD COLUMN "standard" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "stichwort" text;--> statement-breakpoint
ALTER TABLE "product_aliases" ADD COLUMN "household_id" uuid;--> statement-breakpoint
UPDATE "product_aliases" a SET "household_id" = p."household_id" FROM "products" p WHERE p."id" = a."product_id";--> statement-breakpoint
ALTER TABLE "product_aliases" ALTER COLUMN "household_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "product_aliases" DROP CONSTRAINT "product_aliases_merchant_text_unique";--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "haushalt_id" uuid;--> statement-breakpoint
ALTER TABLE "product_aliases" ADD CONSTRAINT "product_aliases_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_haushalt_id_households_id_fk" FOREIGN KEY ("haushalt_id") REFERENCES "public"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_haushalt_nutzer_unique" UNIQUE("household_id","user_id");--> statement-breakpoint
ALTER TABLE "households" ADD CONSTRAINT "households_stichwort_unique" UNIQUE("stichwort");--> statement-breakpoint
ALTER TABLE "product_aliases" ADD CONSTRAINT "product_aliases_haushalt_merchant_text_unique" UNIQUE("household_id","merchant_id","raw_text_normalized");--> statement-breakpoint
-- Von Hand (drizzle kennt ihn nicht, siehe 0009): der Teilindex fuer Regeln OHNE Haendler
-- galt ueber alle Haushalte — jetzt je Haushalt, wie der zusammengesetzte oben.
DROP INDEX "product_aliases_raw_text_no_merchant_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "product_aliases_haushalt_text_ohne_haendler_unique" ON "product_aliases" ("household_id", "raw_text_normalized") WHERE "merchant_id" IS NULL;--> statement-breakpoint
ALTER TABLE "households" ADD CONSTRAINT "households_stichwort_form" CHECK ("households"."stichwort" ~ '^[a-z0-9-]{2,20}$' and "households"."stichwort" <> 'privat');--> statement-breakpoint
-- Daten: bis heute hat jeder Mensch genau eine Mitgliedschaft — sie wird sein Standard.
-- (Erst die Spalte setzen, dann den Teilindex anlegen.)
UPDATE "household_members" SET "standard" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_ein_standard" ON "household_members" USING btree ("user_id") WHERE standard;--> statement-breakpoint
-- Daten: offene Bons ohne Privat-Wunsch fuer den Haushalt sichtbar (Entscheidung: „ja, sichtbar
-- machen“). Der Papierkorb ('verworfen') bleibt, wie er ist; bestaetigte Bons haben ihre
-- Sichtbarkeit beim Bestaetigen bekommen.
UPDATE "receipts" SET "sichtbarkeit" = 'geteilt'
  WHERE "status" IN ('pending', 'extracting', 'review', 'failed', 'doppelt')
    AND "privat_gewuenscht" IS NOT TRUE;
