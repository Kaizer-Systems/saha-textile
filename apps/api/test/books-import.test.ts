import { NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BOOKS_PAISE_MAX, type ImportBringIn, VOUCHER_LINES_MAX } from '@saha-textile/contracts';
import type { LedgerMatch } from '@saha-textile/core-domain';
import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { LargeRequests } from '../src/common/large-requests';
import { bodyLimitFromRouteConfig } from '../src/common/route-body-limit';
import { BooksImportController, BooksImportService, applyChoices, readFile } from '../src/ledger/books-import';
import { LedgerModule } from '../src/ledger/ledger.module';
import { dayChecks, dayRefusal } from './day-checks';

/** Bringing books in from Tally or a trial balance (accounts brief I1, W1–W3), and undoing it. */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const owner = { userId: 'adm_owner', permissions: ['accounts.post', 'accounts.lock'] } as never;

/** A trial balance in our template: cash, capital, a bank, output tax, a customer, and a ledger with nothing in it. */
const CSV = [
	'Ledger,Group,Debit,Credit',
	'Cash,Cash-in-Hand,"5,000",',
	'Capital,Capital Account,,"20,000"',
	'HDFC Bank,Bank Accounts,"10,000",',
	'Output CGST,Duties & Taxes,,250',
	'Boutique Nila,Sundry Debtors,"5,250",',
	'Old Bank,Bank Accounts,,',
	'Mystery,Odd Group,,',
].join('\n');

const CHART = {
	groups: [
		{ id: 'g_cash', systemKey: 'cash_in_hand' },
		{ id: 'g_cap', systemKey: 'capital_account' },
		{ id: 'g_bank', systemKey: 'bank_accounts' },
		{ id: 'g_tax', systemKey: 'duties_and_taxes' },
		{ id: 'g_debt', systemKey: 'sundry_debtors' },
	],
	ledgers: [
		{ id: 'led_cash', groupId: 'g_cash', name: 'Cash', systemKey: 'cash', roles: [] as string[], active: true },
		{
			id: 'led_ocgst',
			groupId: 'g_tax',
			name: 'Output CGST (shop)',
			systemKey: null,
			roles: ['output_cgst'],
			active: true,
		},
		{
			id: 'led_debtors',
			groupId: 'g_debt',
			name: 'Sundry debtors',
			systemKey: null,
			roles: ['debtors_control'],
			active: true,
		},
	],
};

const bringIn = (over: Partial<ImportBringIn> = {}): ImportBringIn => ({
	source: 'template_csv',
	start: 'year_start',
	startOn: '2026-04-01',
	fileName: 'trial-balance.csv',
	text: CSV,
	locationId: 'loc_bar',
	choices: [],
	...over,
});

function build(options: { saved?: Record<string, unknown>[]; total?: number } = {}) {
	const saved = new Map((options.saved ?? []).map((e) => [e['id'] as string, e]));
	const store = {
		list: async () => [...saved.values()],
		get: async (id: string) => saved.get(id) ?? null,
		save: vi.fn(async (entry: Record<string, unknown>) => void saved.set(entry['id'] as string, entry)),
	};
	const books = { listVouchers: vi.fn(async () => ({ items: [], total: options.total ?? 7 })) };
	let made = 0;
	const ledger = {
		chart: vi.fn(async () => CHART),
		/** A new ledger for each name asked for, as the books make them (`ledgersFor` itself is tested on the ledger). */
		ledgersFor: vi.fn(
			async (
				wanted: readonly ({ name: string; group: { id: string } } | null)[],
				_by: string | null,
				_context: unknown,
			) => {
				const ids = wanted.map((one) => (one ? `led_made_${++made}` : null));
				return { ids, made: ids.flatMap((id) => (id ? [{ id }] : [])) };
			},
		),
		post: vi.fn(
			async (_request: unknown, _context: unknown, _by: string | null, _made: readonly { id: string }[]) => ({
				id: 'jv_open',
			}),
		),
		reverse: vi.fn(async () => ({ id: 'jv_undo' })),
		refuseOpeningOnceFinal: vi.fn(async (_on: string | null) => undefined),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const transactions = {
		withTransaction: vi.fn(async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' })),
	};
	const company = { startBooksFor: vi.fn(async (_day: string, _by: string | null) => undefined) };
	const service = new BooksImportService(
		store as never,
		books as never,
		{ get: async (id: string) => (id === 'loc_bar' ? { id } : null) } as never,
		transactions as never,
		audit as never,
		ledger as never,
		company,
		dayChecks(),
	);
	return { service, store, books, ledger, audit, transactions, saved, company };
}

describe('reading a file and laying choices over the matches', () => {
	it('reads a Tally masters export, and anything else as our trial balance template', () => {
		const xml =
			'<ENVELOPE><GROUP NAME="Cash Boxes"><PARENT>Cash-in-Hand</PARENT></GROUP>' +
			'<LEDGER NAME="Petty Cash"><PARENT>Cash Boxes</PARENT><OPENINGBALANCE>-1000.00</OPENINGBALANCE></LEDGER></ENVELOPE>';
		expect(readFile({ source: 'tally_xml', text: xml })).toEqual([
			{ name: 'Petty Cash', group: 'Cash Boxes', primary: 'Cash-in-Hand', openingPaise: 100_000 },
		]);
		expect(readFile({ source: 'template_csv', text: CSV })).toHaveLength(7);
	});

	it('keeps a match without a choice, takes a chosen ledger, or makes a new one in a chosen group', () => {
		const choose: LedgerMatch = { name: 'Mystery', how: 'choose', ledgerId: null, groupKey: null };
		const matches = [
			choose,
			{ ...choose, name: 'Empty' },
			{ ...choose, name: 'To a ledger' },
			{ ...choose, name: 'New' },
		];
		expect(
			applyChoices(matches, [
				{ name: 'Empty', ledgerId: null, groupKey: null },
				{ name: 'To a ledger', ledgerId: 'led_cash', groupKey: 'ignored' },
				{ name: 'New', ledgerId: null, groupKey: 'sundry_debtors' },
			]),
		).toEqual([
			choose,
			{ ...choose, name: 'Empty' },
			{ name: 'To a ledger', how: 'by_name', ledgerId: 'led_cash', groupKey: null },
			{ name: 'New', how: 'new', ledgerId: null, groupKey: 'sundry_debtors' },
		]);
	});
});

describe('books whose first year is closed', () => {
	it('take no more balances: said at the check, and at Bring in before anything is saved', async () => {
		const { service, ledger, company, store } = build();
		ledger.refuseOpeningOnceFinal.mockRejectedValue(new Error('opening_year_closed'));
		await expect(service.check(bringIn())).rejects.toThrow('opening_year_closed');
		await expect(service.bringIn(bringIn(), undefined)).rejects.toThrow('opening_year_closed');
		// Whatever start day was typed.
		expect(ledger.refuseOpeningOnceFinal.mock.calls).toEqual([[null], [null]]);
		for (const saves of [company.startBooksFor, ledger.ledgersFor, ledger.post, store.save])
			expect(saves).not.toHaveBeenCalled();
	});
});

describe('checking a file (W2–W3)', () => {
	it('matches each ledger, counts what is placed and what to check, and balances the opening trial balance', async () => {
		const preview = await build().service.check(bringIn());
		expect(preview.rows.map((r) => [r.name, r.how, r.ledgerId, r.groupKey])).toEqual([
			['Cash', 'by_name', 'led_cash', null],
			['Capital', 'new', null, 'capital_account'],
			['HDFC Bank', 'new', null, 'bank_accounts'],
			['Output CGST', 'by_tax_head', 'led_ocgst', null],
			['Boutique Nila', 'party', 'led_debtors', null],
			['Old Bank', 'new', null, 'bank_accounts'],
			['Mystery', 'choose', null, null],
		]);
		expect(preview).toMatchObject({
			matched: 6,
			toCheck: 4,
			debitPaise: 2_025_000,
			creditPaise: 2_025_000,
			balanced: true,
			toChoose: 0,
		});
	});

	it('refuses a file it can read nothing from', async () => {
		await expect(build().service.check(bringIn({ text: 'Name,Amount\nCash,5' }))).rejects.toMatchObject(
			refusal('import_nothing_read'),
		);
	});
});

describe('bringing the books in (W3)', () => {
	it('makes the new ledgers with a balance, posts one opening journal the day before the books start, and logs it', async () => {
		const { service, ledger, store, audit, transactions, company } = build();
		const entry = await service.bringIn(bringIn(), owner, now);
		// The new ledgers are saved with the journal's own step, and the journal is given them.
		const tx = { session: 'tx' };
		const wanted = [
			null,
			{ name: 'Capital', group: CHART.groups[1] },
			{ name: 'HDFC Bank', group: CHART.groups[2] },
			null,
			null,
			null,
			null,
		];
		expect(ledger.ledgersFor.mock.calls).toEqual([[wanted, 'adm_owner', tx]]);
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
		const [request, context, by, made] = ledger.post.mock.calls[0] as unknown as [
			Record<string, unknown>,
			unknown,
			unknown,
			{ id: string }[],
		];
		expect(made.map((l) => l.id)).toEqual(['led_made_1', 'led_made_2']);
		expect(request).toMatchObject({
			kind: 'journal',
			date: '2026-03-31',
			narration: 'Opening balances brought in from trial-balance.csv',
			source: { type: 'import', id: entry.id, number: null },
			idempotencyKey: `booksImport:${entry.id}`,
			lines: [
				{
					ledger: { id: 'led_cash' },
					locationId: 'loc_bar',
					narration: 'Opening balance',
					debitPaise: 500_000,
				},
				{
					ledger: { id: 'led_made_1' },
					locationId: 'loc_bar',
					narration: 'Opening balance',
					creditPaise: 2_000_000,
				},
				{
					ledger: { id: 'led_made_2' },
					locationId: 'loc_bar',
					narration: 'Opening balance',
					debitPaise: 1_000_000,
				},
				{
					ledger: { id: 'led_ocgst' },
					locationId: 'loc_bar',
					narration: 'Opening balance',
					creditPaise: 25_000,
				},
				{
					ledger: { id: 'led_debtors' },
					locationId: 'loc_bar',
					narration: 'Opening balance · Boutique Nila',
					debitPaise: 525_000,
				},
			],
		});
		expect([context, by]).toEqual([{ session: 'tx' }, 'adm_owner']);
		expect(entry).toMatchObject({
			source: 'template_csv',
			fileName: 'trial-balance.csv',
			startOn: '2026-04-01',
			locationId: 'loc_bar',
			voucherId: 'jv_open',
			ledgersMade: ['led_made_1', 'led_made_2'],
			debitPaise: 2_025_000,
			createdBy: 'adm_owner',
			createdAt: at,
			undoneAt: null,
			undoneBy: null,
			vouchersAtImport: 7,
		});
		expect(entry.id).toMatch(/^imp_/);
		// The import's record stands with its journal, in one transaction, once the books start day is one with it.
		expect(store.save).toHaveBeenCalledWith(entry, { session: 'tx' });
		expect(company.startBooksFor).toHaveBeenCalledWith(entry.startOn, entry.createdBy);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_owner',
				action: 'accounts.import',
				entityType: 'booksImport',
				entityId: entry.id,
				retentionTier: 'financial_security',
				metadata: { source: 'template_csv', ledgers: 7, made: 2 },
			}),
			{ session: 'tx' },
		);
	});

	it('brings in a ledger the person placed, names no file when there is none, and by nobody when no one is signed in', async () => {
		const { service, ledger } = build();
		const text = `${CSV}\nSundry,Odd Group,100,\nDrawings,Odd Group,,100`;
		const entry = await service.bringIn(
			bringIn({
				text,
				fileName: '',
				choices: [
					{ name: 'Sundry', ledgerId: 'led_cash', groupKey: null },
					{ name: 'Drawings', ledgerId: null, groupKey: 'capital_account' },
				],
			}),
			undefined,
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ narration: 'Opening balances brought in' });
		expect(ledger.post.mock.calls[0]?.[2]).toBeNull();
		expect(ledger.ledgersFor.mock.calls[0]?.[0].flatMap((one) => (one ? [one.name] : []))).toEqual([
			'Capital',
			'HDFC Bank',
			'Drawings',
		]);
		expect(entry.createdBy).toBeNull();
	});

	it('refuses ledgers still to place, an unbalanced file, one with nothing in it, and a location it doesn’t know', async () => {
		const unplaced = `${CSV}\nSundry,Odd Group,100,\nDrawings,Odd Group,,100`;
		await expect(build().service.bringIn(bringIn({ text: unplaced }), owner)).rejects.toMatchObject(
			refusal('import_ledgers_to_choose'),
		);
		const lopsided = 'Ledger,Group,Debit,Credit\nCash,Cash-in-Hand,100,\nCapital,Capital Account,,90';
		await expect(build().service.bringIn(bringIn({ text: lopsided }), owner)).rejects.toMatchObject(
			refusal('import_not_balanced'),
		);
		const empty = 'Ledger,Group,Debit,Credit\nCash,Cash-in-Hand,,';
		await expect(build().service.bringIn(bringIn({ text: empty }), owner)).rejects.toMatchObject(
			refusal('import_nothing_to_bring'),
		);
		await expect(build().service.bringIn(bringIn({ locationId: 'loc_gone' }), owner)).rejects.toMatchObject(
			refusal('location_unknown'),
		);
	});

	it('brings the same balances in once: refused while that import stands, free again once it is undone', async () => {
		const { service, ledger, store } = build();
		const first = await service.bringIn(bringIn(), owner, now);
		await expect(service.bringIn(bringIn({ fileName: 'again.csv' }), owner, now)).rejects.toMatchObject({
			...refusal('import_already_brought_in'),
			status: 409,
		});
		expect(ledger.post).toHaveBeenCalledTimes(1);
		await store.save({ ...first, undoneAt: at } as never);
		expect((await service.bringIn(bringIn(), owner, now)).id).not.toBe(first.id);
	});

	it('says so too when a second one sent at the same moment is refused by the store, and passes any other failure on', async () => {
		const twice = build();
		twice.store.save.mockRejectedValueOnce(new Error('import_already_brought_in'));
		await expect(twice.service.bringIn(bringIn(), owner, now)).rejects.toMatchObject({
			...refusal('import_already_brought_in'),
			status: 409,
		});
		expect(twice.audit.append).not.toHaveBeenCalled();
		const down = build();
		down.store.save.mockRejectedValueOnce(new Error('the database is away'));
		await expect(down.service.bringIn(bringIn(), owner, now)).rejects.toThrow('the database is away');
		const odd = build();
		odd.store.save.mockRejectedValueOnce('closed');
		await expect(odd.service.bringIn(bringIn(), owner, now)).rejects.toBe('closed');
	});

	it('asks the start day’s own rule before anything is made', async () => {
		const { service, company, ledger, saved } = build();
		await expect(service.bringIn(bringIn({ startOn: '2026-02-30' }), owner)).rejects.toMatchObject(
			dayRefusal('date_not_a_day'),
		);
		expect(company.startBooksFor).not.toHaveBeenCalled();
		expect(ledger.ledgersFor).not.toHaveBeenCalled();
		expect(saved.size).toBe(0);
	});

	it('refuses a new ledger in a group the chart doesn’t have', async () => {
		const text = `${CSV}\nSundry,Odd Group,100,\nDrawings,Odd Group,,100`;
		const placed = bringIn({
			text,
			choices: [
				{ name: 'Sundry', ledgerId: 'led_cash', groupKey: null },
				{ name: 'Drawings', ledgerId: null, groupKey: 'investments' },
			],
		});
		await expect(build().service.bringIn(placed, owner)).rejects.toMatchObject(refusal('import_group_unknown'));
	});
});

describe('the chart an import is placed on', () => {
	it('is read again in its step: a ledger somebody made since the check is used, and none switched off', async () => {
		const { service, ledger } = build();
		const bank = {
			id: 'led_bank',
			groupId: 'g_bank',
			name: 'HDFC Bank',
			systemKey: null,
			roles: [],
			active: true,
		} as never;
		const cashOff = CHART.ledgers.map((l) => ({ ...l, active: l.id !== 'led_cash' }));
		ledger.chart
			.mockResolvedValueOnce(CHART)
			.mockResolvedValueOnce({ groups: CHART.groups, ledgers: [...cashOff, bank] });
		await service.bringIn(bringIn(), owner);
		const { lines } = ledger.post.mock.calls[0]?.[0] as { lines: { ledger: { id: string } }[] };
		expect(lines.map((l) => l.ledger.id)).toEqual([
			'led_made_1',
			'led_made_2',
			'led_bank',
			'led_ocgst',
			'led_debtors',
		]);
		expect(ledger.ledgersFor.mock.calls[0]?.[0].slice(0, 3)).toEqual([
			{ name: 'Cash', group: CHART.groups[0] },
			{ name: 'Capital', group: CHART.groups[1] },
			null,
		]);
	});
});

describe('what one opening journal can’t hold', () => {
	/** Both the check and Bring in answer it, and nothing is saved. */
	const answer = async (text: string, source: 'template_csv' | 'tally_xml' = 'template_csv') => {
		const { service, company, store, ledger } = build();
		const said = await Promise.all(
			[service.check(bringIn({ text, source })), service.bringIn(bringIn({ text, source }), owner)].map((asked) =>
				asked.then(
					() => 'taken',
					(error: { response: { issues: { code: string; params?: unknown }[] } }) => {
						const { code, params } = error.response.issues[0] as { code: string; params?: unknown };
						return [code, params];
					},
				),
			),
		);
		for (const saves of [company.startBooksFor, ledger.ledgersFor, ledger.post, store.save])
			expect(saves).not.toHaveBeenCalled();
		expect(said[1]).toEqual(said[0]);
		return said[0];
	};
	const csv = (...rows: string[]) => ['Ledger,Group,Debit,Credit', ...rows].join('\n');

	it('is said by the check: more rows than one voucher has lines, whatever they are, and none of them is read', async () => {
		const many = ['import_too_many_rows', { limit: VOUCHER_LINES_MAX }];
		const parties = Array.from({ length: VOUCHER_LINES_MAX }, (_, i) => `Party ${i},Sundry Debtors,0,`);
		expect(await answer(csv(...parties, 'Cash,Cash-in-Hand,,0'))).toEqual(many);
		expect(await answer('<LEDGER NAME="a">'.repeat(VOUCHER_LINES_MAX + 1), 'tally_xml')).toEqual(many);
	});

	it('so many long names that the journal would outgrow its record, with how many such rows fit', async () => {
		const names = Array.from({ length: 19_000 }, (_, i) => `${i} `.padEnd(100, 'ক'));
		const [code, params] = (await answer(csv(...names.map((name) => `${name},Sundry Debtors,1,`)))) as [
			string,
			object,
		];
		expect([code, params]).toEqual(['import_too_many_rows', { limit: expect.any(Number) }]);
		const { limit } = params as { limit: number };
		expect([limit > 14_000, limit < 19_000]).toEqual([true, true]);
	});

	it('a name its new ledger can’t have, shown as far as it helps to find it, or its line can’t hold', async () => {
		const name = `Rent ${'of the godown '.repeat(20)}`.trim();
		expect(await answer(csv(`${name},Bank Accounts,5,`, 'Capital,Capital Account,,5'))).toEqual([
			'import_name_length',
			{ name: `${name.slice(0, 80)}…`, min: 2, max: 80 },
		]);
		expect(await answer(csv('X,Bank Accounts,5,', 'Capital,Capital Account,,5'))).toEqual([
			'import_name_length',
			{ name: 'X', min: 2, max: 80 },
		]);
		expect(await answer(csv(`${name},Sundry Debtors,5,`, 'Capital,Capital Account,,5'))).toEqual([
			'import_name_length',
			{ name: `${name.slice(0, 80)}…`, min: 1, max: 182 },
		]);
	});

	it('more money than the books take on one entry', async () => {
		const most = BOOKS_PAISE_MAX / 100;
		expect(await answer(csv(`Cash,Cash-in-Hand,${most},`, 'Boutique,Sundry Debtors,1,'))).toEqual([
			'import_too_large',
			{ limitINR: most },
		]);
	});
});

describe('the imports and undoing one (W3)', () => {
	const entry = (over: Record<string, unknown> = {}) => ({
		id: 'imp_1',
		source: 'tally_xml',
		fileName: 'masters.xml',
		startOn: '2026-04-01',
		locationId: 'loc_bar',
		voucherId: 'jv_open',
		ledgersMade: ['led_made_1'],
		debitPaise: 2_025_000,
		createdBy: 'adm_owner',
		createdAt: at,
		undoneAt: null,
		undoneBy: null,
		vouchersAtImport: 7,
		...over,
	});

	it('lists the imports without the count of vouchers kept for undoing', async () => {
		const list = await build({ saved: [entry()] }).service.list();
		expect(list).toEqual([
			{
				id: 'imp_1',
				source: 'tally_xml',
				fileName: 'masters.xml',
				startOn: '2026-04-01',
				locationId: 'loc_bar',
				voucherId: 'jv_open',
				ledgersMade: ['led_made_1'],
				debitPaise: 2_025_000,
				createdBy: 'adm_owner',
				createdAt: at,
				undoneAt: null,
				undoneBy: null,
			},
		]);
	});

	it('reverses the opening journal while nothing new is posted, and logs it', async () => {
		const { service, ledger, store, audit, transactions } = build({ saved: [entry()], total: 8 });
		const undone = await service.undo('imp_1', owner, now);
		expect(ledger.reverse).toHaveBeenCalledWith(
			'jv_open',
			{ date: '2026-03-31', reason: 'Import undone', idempotencyKey: 'booksImportUndo:imp_1' },
			owner,
		);
		// The reversal, the record and the edit log's line are one transaction.
		expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
		expect(store.save).toHaveBeenCalledWith(expect.objectContaining({ undoneAt: at, undoneBy: 'adm_owner' }), {
			session: 'tx',
		});
		expect(undone).toMatchObject({ undoneAt: at, undoneBy: 'adm_owner' });
		expect(undone).not.toHaveProperty('vouchersAtImport');
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'accounts.import.undo',
				entityId: 'imp_1',
				actorUserId: 'adm_owner',
				metadata: {},
			}),
			{ session: 'tx' },
		);
		const nobody = build({ saved: [entry()], total: 7 });
		expect((await nobody.service.undo('imp_1', undefined)).undoneBy).toBeNull();
	});

	it('refuses an import that isn’t there, one undone already, and one the books have moved on from', async () => {
		const missing = build().service.undo('imp_9', owner);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('import_not_found'));
		await expect(build({ saved: [entry({ undoneAt: at })] }).service.undo('imp_1', owner)).rejects.toMatchObject(
			refusal('import_undone'),
		);
		await expect(build({ saved: [entry()], total: 9 }).service.undo('imp_1', owner)).rejects.toMatchObject(
			refusal('import_books_in_use'),
		);
	});

	it('counts nothing for a later import that was undone: its journal and the reversal cancel', async () => {
		const later = (over: Record<string, unknown>) => entry({ id: 'imp_2', vouchersAtImport: 8, ...over });
		const undo = (over: Record<string, unknown>) =>
			build({ saved: [entry(), later(over)], total: 10 }).service.undo('imp_1', owner, now);
		expect((await undo({ undoneAt: at })).undoneAt).toBe(at);
		await expect(undo({})).rejects.toMatchObject(refusal('import_books_in_use'));
		// One undone before this import came in is among the entries the books held then.
		await expect(undo({ undoneAt: at, vouchersAtImport: 5 })).rejects.toMatchObject(refusal('import_books_in_use'));
	});

	it('keeps the import when an entry was posted while it was being undone', async () => {
		const { service, books, store } = build({ saved: [entry()], total: 9 });
		books.listVouchers.mockResolvedValueOnce({ items: [], total: 8 });
		await expect(service.undo('imp_1', owner, now)).rejects.toMatchObject(refusal('import_books_in_use'));
		expect(store.save).not.toHaveBeenCalled();
	});
});

describe('the turn of a large import', () => {
	it('is over once the file is read and checked, before the first ledger is made', async () => {
		const { service, ledger } = build();
		const checked = vi.fn();
		await expect(
			service.bringIn(bringIn({ text: 'Name,Amount\nCash,5' }), owner, now, checked),
		).rejects.toBeDefined();
		expect(checked).not.toHaveBeenCalled();
		await service.bringIn(bringIn(), owner, now, checked);
		expect(checked).toHaveBeenCalledBefore(ledger.ledgersFor);
	});

	it('is given back by the route', async () => {
		const bringingIn = vi.fn(async (...[, , , checked]: Parameters<BooksImportService['bringIn']>) => checked?.());
		const server = Fastify({ bodyLimit: 100 });
		server.addHook('onRoute', bodyLimitFromRouteConfig);
		new LargeRequests(async () => true).attach(server);
		const controller = new BooksImportController({ bringIn: bringingIn } as never);
		const posted: (() => void)[] = [];
		server.post('/', { config: { bodyLimit: 10_000 } }, async (request) => {
			await controller.bringIn(bringIn(), owner, request);
			// Its ledgers are still being made when the next one is read.
			if (!posted.length) await new Promise<void>((done) => posted.push(done));
			return 'brought in';
		});
		const send = async () =>
			(await server.inject({ method: 'POST', url: '/', payload: { text: 'x'.repeat(200) } })).body;
		const first = send();
		expect(await send()).toBe('brought in');
		posted[0]?.();
		expect(await first).toBe('brought in');
		await server.close();
	});
});

describe('the import routes', () => {
	it('hand each call to the service: listing needs accounts.index, checking and bringing in accounts.post, undoing accounts.lock', () => {
		const imports = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new BooksImportController(imports as never);
		const body = bringIn();
		const asked = {} as FastifyRequest;
		expect([
			c.list(),
			c.check(body),
			c.bringIn(body, owner, asked),
			c.bringIn(body, undefined, asked),
			c.undo('imp_1', owner),
			c.undo('imp_1'),
		]).toEqual([
			['list'],
			['check', body],
			['bringIn', body, owner, undefined, expect.any(Function)],
			['bringIn', body, undefined, undefined, expect.any(Function)],
			['undo', 'imp_1', owner],
			['undo', 'imp_1', undefined],
		]);
		const perm = (m: keyof BooksImportController) =>
			new Reflector().get(PERMISSIONS_KEY, BooksImportController.prototype[m]);
		expect([perm('list'), perm('check'), perm('bringIn'), perm('undo')]).toEqual([
			['accounts.index'],
			['accounts.post'],
			['accounts.post'],
			['accounts.lock'],
		]);
		expect(Reflect.getMetadata('controllers', LedgerModule)).toContain(BooksImportController);
		expect(Reflect.getMetadata('providers', LedgerModule)).toContain(BooksImportService);
	});
});
