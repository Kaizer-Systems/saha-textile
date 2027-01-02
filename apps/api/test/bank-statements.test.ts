import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksController } from '../src/banks/banks.controller';
import { BanksModule } from '../src/banks/banks.module';
import { StatementsService } from '../src/banks/statements.service';
import { plainSteps } from './plain-steps';

/** Bank statements (accounts brief BA4–BA6). */

const NOW = new Date('2026-11-28T06:00:00.000Z');
const BY = { userId: 'usr_asha', permissions: ['accounts.edit'] } as never;
const LAYOUT = {
	id: 'lay_hdfc',
	name: 'HDFC',
	skipRows: 1,
	dateFormat: 'DD/MM/YY',
	money: 'split',
	columns: {
		date: 0,
		description: 1,
		reference: 2,
		withdrawal: 3,
		deposit: 4,
		amount: null,
		drcr: null,
		balance: null,
	},
	updatedAt: NOW.toISOString(),
};

function setup() {
	const layouts = [LAYOUT];
	const inserted: unknown[][] = [];
	const imports: Record<string, unknown>[] = [];
	/** The lines the account holds. */
	const held: Record<string, unknown>[] = [
		{ ...line({ reference: 'CCAV98240', inPaise: 9_824_000 }), key: 'a' },
		{ ...line({ reference: 'CCAV1' }), key: 'b' },
		{ ...line({ reference: 'CCAV2' }), key: 'c' },
	];
	const append = vi.fn(async (..._line: unknown[]) => undefined);
	const service = new StatementsService(
		{
			layouts: async () => layouts,
			saveLayout: async (l: typeof LAYOUT) => {
				const at = layouts.findIndex((one) => one.id === l.id);
				layouts.splice(at < 0 ? layouts.length : at, 1, l);
			},
			inPeriod: async (_id: string, from: string, to: string) =>
				held.filter(({ date }) => String(date) >= from && String(date) <= to),
			insertLines: async (lines: unknown[]) => void inserted.push(lines),
			insertImport: async (entry: Record<string, unknown>) => void imports.push(entry),
			lines: vi.fn(async () => ({ items: [], total: 0, counts: {} })),
		} as never,
		{ get: async (id: string) => (id === 'bank_1' ? { id } : null) } as never,
		plainSteps,
		{ append },
	);
	return { service, inserted, imports, layouts, held, append };
}

const line = (patch: Record<string, unknown> = {}) => ({
	date: '2026-11-25',
	description: 'UPI IN',
	reference: 'U1',
	outPaise: 0,
	inPaise: 1_000,
	balancePaise: null,
	...patch,
});

describe('statement layouts (BA5)', () => {
	it('saves a layout that has a date, a description and its money columns, new or replacing', async () => {
		const s = setup();
		const { id: _id, updatedAt: expectedUpdatedAt, ...fields } = LAYOUT;
		const write = { ...fields, expectedUpdatedAt: null };
		const fresh = await s.service.saveLayout({ ...write, id: null } as never, BY, NOW);
		expect(fresh.id).toMatch(/^lay_/);
		// Next saves it again as it is: nothing is written, whichever copy the page had.
		const later = new Date(NOW.getTime() + 60_000);
		expect(await s.service.saveLayout({ ...write, id: 'lay_hdfc' } as never, BY, later)).toEqual(LAYOUT);
		expect(s.append).toHaveBeenCalledTimes(1);
		const change = { ...write, id: 'lay_hdfc', skipRows: 9 };
		const changed = await s.service.saveLayout({ ...change, expectedUpdatedAt } as never, undefined, later);
		expect(changed).toEqual({ ...LAYOUT, skipRows: 9, updatedAt: later.toISOString() });
		// What each save wrote in the edit log: every field of a new one, and what a change changed.
		expect(s.append.mock.calls).toEqual([
			[
				'usr_asha',
				'bank.layout.save',
				'bankLayout',
				fresh.id,
				expect.arrayContaining([{ field: 'skipRows', before: null, after: 1 }]),
				{ name: 'HDFC' },
				{},
			],
			[
				null,
				'bank.layout.save',
				'bankLayout',
				'lay_hdfc',
				[{ field: 'skipRows', before: 1, after: 9 }],
				{ name: 'HDFC' },
				{},
			],
		]);
		// Matched from a copy somebody else has changed since: refused, as is a layout that isn't there.
		for (const copy of [expectedUpdatedAt, null])
			await expect(
				s.service.saveLayout({ ...change, skipRows: 4, expectedUpdatedAt: copy } as never, BY, later),
			).rejects.toMatchObject({ status: 409, response: { issues: [{ code: 'stale_revision' }] } });
		await expect(s.service.saveLayout({ ...write, id: 'lay_gone' } as never, BY)).rejects.toMatchObject({
			response: { message: 'bank_layout_unknown' },
		});
		await s.service.saveLayout(
			{
				...write,
				id: null,
				money: 'signed_drcr',
				columns: { ...write.columns, amount: 3, drcr: 4 },
			} as never,
			BY,
		);
		const missing = (columns: Record<string, unknown>, money = 'split') =>
			expect(
				s.service.saveLayout(
					{ ...write, id: null, money, columns: { ...write.columns, ...columns } } as never,
					BY,
				),
			).rejects.toThrow('bank_layout_incomplete');
		await missing({ date: null });
		await missing({ description: null });
		await missing({ deposit: null });
		await missing({ amount: null }, 'signed_drcr');
		expect((await s.service.layouts()).length).toBe(3);
		// The second answer to a layout that was added.
		expect(await s.service.layout(fresh.id)).toEqual(fresh);
		await expect(s.service.layout('lay_gone')).rejects.toMatchObject({ status: 404 });
	});
});

describe('reading and saving a statement (BA6)', () => {
	it('reads the rows by the layout and marks the lines already held', async () => {
		const s = setup();
		const preview = await s.service.preview('bank_1', {
			layoutId: 'lay_hdfc',
			rows: [
				['Date', 'Narration', 'Ref', 'W', 'D'],
				['25/11/26', 'NEFT CR CCAVENUE', 'CCAV98240', '', '98,240.00'],
				['26/11/26', 'UPI IN', 'U1', '', '15.00'],
				['bad', '', '', '', ''],
			],
		});
		expect(preview.lines.map((l) => [l.reference, l.already])).toEqual([
			['CCAV98240', true],
			['U1', false],
		]);
		expect(preview.problems).toEqual([{ row: 4, problem: 'date_unreadable' }]);
		const none = await s.service.preview('bank_1', { layoutId: 'lay_hdfc', rows: [['Date', 'Narration']] });
		expect(none.lines).toEqual([]);
		await expect(s.service.preview('bank_none', { layoutId: 'lay_hdfc', rows: [] })).rejects.toThrow(
			'bank_account_not_found',
		);
		await expect(s.service.preview('bank_1', { layoutId: 'lay_none', rows: [] })).rejects.toThrow(
			'bank_layout_unknown',
		);
	});

	it('keeps two identical lines of one file, and finds both again when the file comes back (B-08)', async () => {
		const s = setup();
		const atm = { reference: '', description: 'ATM CASH WDL BARASAT', outPaise: 50_000, inPaise: 0 };
		const write = {
			fileName: 'sbi-12-may.csv',
			openingPaise: 12_123_400,
			closingPaise: 12_023_400,
			lines: [line(atm), line(atm)],
		};
		const first = await s.service.save('bank_1', write as never, undefined, NOW);
		expect(first).toMatchObject({ saved: 2, skipped: 0 });
		const keys = (s.inserted[0] as { key: string }[]).map((l) => l.key);
		expect(keys).toEqual(['2026-11-25|50000|0|ATM CASH WDL BARASAT', '2026-11-25|50000|0|ATM CASH WDL BARASAT|#2']);
		s.held.push(...(s.inserted[0] as Record<string, unknown>[]));
		expect(await s.service.save('bank_1', write as never, undefined, NOW)).toMatchObject({ saved: 0, skipped: 2 });
	});

	it('saves only when opening plus lines is the closing, each line once, recording the import', async () => {
		const s = setup();
		const write = {
			fileName: 'Acct_4821.csv',
			openingPaise: 5_000,
			closingPaise: 9_000,
			lines: [
				line(),
				line(),
				line({ reference: 'CCAV1', inPaise: 1_000 }),
				line({ reference: 'U2', date: '2026-11-27' }),
			],
		};
		const entry = await s.service.save('bank_1', write as never, { userId: 'adm_owner' } as never, NOW);
		expect(entry).toMatchObject({
			// B-08: the repeated U1 line is a line of its own; only CCAV1, held before, is skipped.
			saved: 3,
			skipped: 1,
			lastDate: '2026-11-27',
			by: 'adm_owner',
			fileName: 'Acct_4821.csv',
		});
		expect(
			(s.inserted[0] as { reference: string; status: string; importId: string }[]).map((l) => [
				l.reference,
				l.status,
				l.importId === entry.id,
			]),
		).toEqual([
			['U1', 'unmatched', true],
			['U1', 'unmatched', true],
			['U2', 'unmatched', true],
		]);
		await expect(
			s.service.save('bank_1', { ...write, closingPaise: 8_999 } as never, undefined, NOW),
		).rejects.toThrow('statement_totals_differ:9000');
		const none = setup();
		const all = await none.service.save(
			'bank_1',
			{ fileName: '', openingPaise: 0, closingPaise: 1_000, lines: [line({ reference: 'CCAV2' })] } as never,
			undefined,
			NOW,
		);
		expect([all.saved, all.skipped, all.by, none.inserted.length]).toEqual([0, 1, null, 0]);
		await expect(none.service.save('bank_none', write as never, undefined)).rejects.toThrow(
			'bank_account_not_found',
		);
		await none.service.lines('bank_1', {
			from: '2026-11-01',
			to: '2026-11-30',
			status: null,
			page: 1,
			pageSize: 50,
		});
	});
});

describe('statement routes', () => {
	it('read behind accounts.index, change behind accounts.edit, wired into the API', async () => {
		const st = Object.fromEntries(
			['layouts', 'saveLayout', 'preview', 'save', 'lines'].map((m) => [m, vi.fn(async () => m)]),
		);
		const c = new BanksController({} as never, st as never, {} as never);
		const p = { userId: 'u' } as never;
		expect([
			await c.layouts(),
			await c.saveLayout({} as never, p),
			await c.preview('b', {} as never),
			await c.saveLines('b', {} as never, p),
			await c.lines('b', {} as never),
		]).toEqual(['layouts', 'saveLayout', 'preview', 'save', 'lines']);
		expect(st['saveLayout']).toHaveBeenCalledWith({}, p);
		const perm = (m: keyof BanksController) => new Reflector().get(PERMISSIONS_KEY, BanksController.prototype[m]);
		expect([perm('layouts'), perm('lines')]).toEqual([['accounts.index'], ['accounts.index']]);
		expect([perm('saveLayout'), perm('preview'), perm('saveLines')]).toEqual(Array(3).fill(['accounts.edit']));
		expect(Reflect.getMetadata('providers', BanksModule)).toContain(StatementsService);
	});
});
