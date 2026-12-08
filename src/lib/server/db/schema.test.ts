import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, it, expect } from 'vitest';
import { households, users, sessions, householdMembers } from './schema';
import { getTableName } from 'drizzle-orm';

describe('Grundschema', () => {
	it('legt die drei Basistabellen an', () => {
		expect(getTableName(households)).toBe('households');
		expect(getTableName(users)).toBe('users');
		expect(getTableName(sessions)).toBe('sessions');
	});
	it('verankert Nutzer an einem Haushalt', () => {
		// users.household_id ist am 18.09.2026 gefallen. Die Zugehoerigkeit liegt seither
		// ausschliesslich in household_members — zusammen mit der Rolle, zu der sie gehoert.
		expect('householdId' in users).toBe(false);
	});
	it('macht oidc_sub eindeutig', () => {
		expect(users.oidcSub.isUnique).toBe(true);
	});
});

describe('Mitgliedschaft', () => {
	it('legt household_members an', () => {
		expect(getTableName(householdMembers)).toBe('household_members');
	});
	it('laesst einen Nutzer in mehreren Haushalten zu, je Haushalt einmal (0.16.0)', () => {
		// Welcher Haushalt gemeint ist, sagt seit 0.16.0 die Sitzung (sessions.haushalt_id),
		// sonst die Standard-Mitgliedschaft — siehe Kommentar an householdMembers.
		expect(householdMembers.userId.isUnique).toBe(false);
		const cfg = getTableConfig(householdMembers);
		expect(cfg.uniqueConstraints.map((u) => u.columns.map((c) => c.name))).toEqual([['household_id', 'user_id']]);
		expect(cfg.indexes.map((i) => i.config.name)).toContain('household_members_ein_standard');
	});
	it('verlangt fuer jede Mitgliedschaft eine Rolle', () => {
		expect(householdMembers.rolle.notNull).toBe(true);
	});
});
