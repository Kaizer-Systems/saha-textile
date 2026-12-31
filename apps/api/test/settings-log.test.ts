import type { AuditLog } from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { changedFields, NO_SETTINGS_LOG, SettingsLog } from '../src/infra/settings-log';

/** The settings' edit log: what a save changed, and its line written in the save's own step. */

const LINE = { action: 'settings.brand.update', entityType: 'brand_kit', by: 'adm_1', retentionTier: 'catalog_admin' };

function setup(over: { append?: () => Promise<never> } = {}) {
	const context = { transaction: 'one' } as unknown as TransactionContext;
	const rows: AuditLog[] = [];
	const append = vi.fn(async (row: AuditLog, _context?: TransactionContext) => {
		if (over.append) return over.append();
		rows.push(row);
		return row;
	});
	const log = new SettingsLog({ withTransaction: (work) => work(context) }, { append });
	return { log, rows, append, context };
}

describe('what a save changed', () => {
	it('names each field from what to what, one inside another by its path', () => {
		expect(
			changedFields(
				{ shopName: 'Old name', socials: { facebook: 'a', x: 'b' }, modeSwitch: true },
				{ shopName: 'New name', socials: { facebook: 'a', x: 'c' }, modeSwitch: true },
			),
		).toEqual([
			{ field: 'shopName', before: 'Old name', after: 'New name' },
			{ field: 'socials.x', before: 'b', after: 'c' },
		]);
	});

	it('leaves out what every record keeps about itself, but not the same name deeper down', () => {
		const about = { id: 'a', createdAt: '1', updatedAt: '1', updatedBy: 'x', revision: 1, version: 1 };
		const later = { id: 'b', createdAt: '2', updatedAt: '2', updatedBy: 'y', revision: 2, version: 2 };
		expect(changedFields({ ...about, art: { version: 1 } }, { ...later, art: { version: 2 } })).toEqual([
			{ field: 'art.version', before: 1, after: 2 },
		]);
	});

	it('reads a field that is not there and an empty one as the same, and a day as its text', () => {
		const day = new Date('2026-12-31T00:00:00.000Z');
		expect(changedFields({ a: undefined, b: null }, {})).toEqual([]);
		expect(changedFields({ on: day }, { on: day.toISOString() })).toEqual([]);
		expect(changedFields({ on: null }, { on: day })).toEqual([
			{ field: 'on', before: null, after: day.toISOString() },
		]);
	});

	it('compares things of a list by their own names, and says when only their order changed', () => {
		const [a, b, c] = [
			{ id: 'a', on: true },
			{ id: 'b', on: true },
			{ path: 'c', on: true },
		];
		expect(changedFields({ list: [a, b] }, { list: [a, { ...b, on: false }, c] })).toEqual([
			{ field: 'list.b.on', before: true, after: false },
			{ field: 'list.c', before: null, after: c },
		]);
		expect(changedFields({ list: [a, b] }, { list: [b] })).toEqual([{ field: 'list.a', before: a, after: null }]);
		expect(changedFields({ list: [a, b] }, { list: [b, a] })).toEqual([
			{ field: 'list.order', before: ['a', 'b'], after: ['b', 'a'] },
		]);
	});

	it('gives any other list whole: plain values, things without a name, and two of the same name', () => {
		for (const [before, after] of [
			[[500, 1000], [500]],
			[[{ on: true }], [{ on: false }]],
			[[{ id: 'a' }], [{ id: 'a' }, { id: 'a', on: true }]],
		])
			expect(changedFields({ list: before }, { list: after })).toEqual([{ field: 'list', before, after }]);
		expect(changedFields({ list: 'none' }, { list: { a: 1 } })).toEqual([
			{ field: 'list', before: 'none', after: { a: 1 } },
		]);
	});

	it('shows a new record whole, and one that was removed', () => {
		expect(changedFields(null, { id: 'loc_1', name: 'Shop', pin: null })).toEqual([
			{ field: 'name', before: null, after: 'Shop' },
		]);
		expect(changedFields({ name: 'Shop' }, null)).toEqual([{ field: 'name', before: 'Shop', after: null }]);
	});
});

describe('a save and its line', () => {
	const line = { ...LINE, retentionTier: 'catalog_admin' as const };

	it('are one step: the line is written with the save’s own context', async () => {
		const { log, rows, append, context } = setup();
		const work = vi.fn(async () => ({
			result: 'saved',
			diffs: [{ field: 'shopName', before: 'a', after: 'b' }],
			entityId: 'kit',
			metadata: { name: 'b' },
		}));
		expect(await log.step(line, work)).toBe('saved');
		expect(work).toHaveBeenCalledWith(context);
		expect(append).toHaveBeenCalledWith(expect.anything(), context);
		expect(rows).toEqual([
			expect.objectContaining({
				id: expect.stringMatching(/^audit_/),
				actorUserId: 'adm_1',
				audience: 'admin',
				action: 'settings.brand.update',
				entityType: 'brand_kit',
				entityId: 'kit',
				retentionTier: 'catalog_admin',
				diffs: [{ field: 'shopName', before: 'a', after: 'b' }],
				metadata: { name: 'b' },
			}),
		]);
	});

	it('writes no line for a save that changed nothing, and names nobody for a script’s', async () => {
		const { log, rows } = setup();
		await log.step(line, async () => ({ result: undefined, diffs: [] }));
		expect(rows).toEqual([]);
		await log.step({ ...line, by: null }, async () => ({ result: undefined, diffs: [{ field: 'a', after: 1 }] }));
		expect(rows).toMatchObject([{ actorUserId: null, entityId: null, metadata: {} }]);
	});

	it('fails the save when its line can’t be written', async () => {
		const { log } = setup({ append: () => Promise.reject(new Error('the trail is away')) });
		await expect(log.step(line, async () => ({ result: 1, diffs: [{ field: 'a', after: 1 }] }))).rejects.toThrow(
			'the trail is away',
		);
	});

	it('saves without a trail for a service made by hand', async () => {
		const work = vi.fn(async () => ({ result: 7, diffs: [{ field: 'a', after: 1 }] }));
		expect(await NO_SETTINGS_LOG.step(line, work)).toBe(7);
		expect(work).toHaveBeenCalledWith();
	});
});
