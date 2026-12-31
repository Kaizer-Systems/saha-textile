import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	DATA_MIGRATIONS,
	MongoBooksImportRepository,
	MongoCashRepository,
	MongoGeneralLedgerRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	CompanyProfileWrite,
	ConvertWrite,
	GstRegistrationWrite,
	ImportBringIn,
	JournalVoucherWrite,
	LocationWrite,
	ShopDetailsWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { BooksImportService } from '../src/ledger/books-import';
import { ConvertService } from '../src/ledger/convert';
import { LedgerService } from '../src/ledger/ledger.service';
import { YearCloseService } from '../src/ledger/year-close';
import { LocationsService } from '../src/locations/locations.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { bootOn, Books, canRun, gstin, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';

/**
 * Entries of more lines than anybody types, on the whole API and the replica set. An import brings its new ledgers, its
 * opening journal and its record in one step, whole or not at all; the year's closing entry has a line for every ledger
 * used at every place, and a company's conversion two.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_import_whole_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/import-whole-replica-set.test.ts
 */
const DATABASE = 'saha_textile_import_whole_test';
const PAN = 'AAAPS4321Q';
const START = '2026-04-01';
const EVE = '2026-03-31';
const MANY = 600;

describe.skipIf(!canRun())('entries of more lines than anybody types', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const imports = () => service(app, BooksImportService);
	const ledger = () => service(app, LedgerService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// The price zone every business belongs to until it is given another.
		await DATA_MIGRATIONS.find((row) => row.id.startsWith('0010'))?.up();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2027-05-20T06:00:00.000Z'));
		const legalName = 'Saha Textile (import)';
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName,
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: START,
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 0 },
			}),
			OWNER_ID,
			true,
			null,
		);
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', PAN),
				legalName,
				terms: { from: '2027-05-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_import',
		);
		const place = { address: '2 Hatibagan Road', city: 'Kolkata', pin: '700004' };
		const store = LocationWrite.parse({
			...place,
			name: 'One store',
			shortCode: 'ONE',
			warehouse: true,
			store: true,
			stateCode: '19',
			gstRegistrationId: 'gst_import',
		});
		storeId = (await service(app, LocationsService).create(store, OWNER_ID)).id;
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({ ...place, legalName, gstin: gstin('19', PAN) }),
			OWNER_ID,
			{ canEdit: true },
		);
		await ledger().setUpBooks(OWNER_ID);
		books = new Books(app);
		await books.load();
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const list = (length: number, row: (i: number) => string) => Array.from({ length }, (_, i) => row(i));
	const newLedger =
		(tag: string, amountINR = 10) =>
		(i: number) =>
			`Expense ${tag} ${i},Indirect Expenses,${amountINR},`;
	/** A file whose balances stand against what the owner put in. */
	const file = (capitalINR: number, rows: readonly string[]) =>
		ImportBringIn.parse({
			source: 'template_csv',
			startOn: START,
			fileName: 'earlier-books.csv',
			text: ['Ledger,Group,Debit,Credit', `Capital,Capital Account,,${capitalINR}`, ...rows].join('\n'),
			locationId: storeId,
		});
	/** How many ledgers of the chart have a name of this tag, and how many different names those are. */
	const ledgersOf = async (tag: string) => {
		const names = (await ledger().chart()).ledgers
			.map((l) => l.name)
			.filter((n) => n.startsWith(`Expense ${tag} `));
		return [names.length, new Set(names).size];
	};
	const inLog = (ids: readonly string[]) =>
		AuditLogModel.countDocuments({ action: 'accounts.ledger.create', entityId: { $in: [...ids] } });

	it('brings in more balances than a person could type, each new ledger with them, and takes them back whole', async () => {
		const before = await books.trial(EVE);
		const parties = list(MANY, (i) => `Party ${i} of Burrabazar,Sundry Debtors,20,`);
		const all = file(MANY * 30, [...list(MANY, newLedger('a')), ...parties]);
		expect(await imports().check(all)).toMatchObject({ balanced: true, toChoose: 0 });
		const entry = await imports().bringIn(all, owner);
		const voucher = await ledger().voucher(entry.voucherId);
		expect([voucher.lines.length, voucher.totalPaise, voucher.date]).toEqual([2 * MANY + 1, rs(MANY * 30), EVE]);
		expect([entry.ledgersMade.length, await inLog(entry.ledgersMade)]).toEqual([MANY, MANY]);
		const stood = await books.trial(EVE);
		expect([stood['Expense a 0'], stood[`Expense a ${MANY - 1}`]]).toEqual([rs(10), rs(10)]);
		expect(Object.values(stood).reduce((sum, paise) => sum + paise, 0)).toBe(0);
		await imports().undo(entry.id, owner);
		expect(await books.trial(EVE)).toEqual(before);
		// They stay in the chart, and the same file brought in again uses them.
		const again = await imports().bringIn(all, owner);
		expect([again.ledgersMade, await ledgersOf('a')]).toEqual([[], [MANY, MANY]]);
		await imports().undo(again.id, owner);
	});

	it('leaves no ledger and no journal when its record can’t be saved', async () => {
		const [had, stood] = [(await imports().list()).length, await books.trial(EVE)];
		const lost = new Error('the database went away');
		vi.spyOn(MongoBooksImportRepository.prototype, 'save').mockRejectedValueOnce(lost);
		await expect(imports().bringIn(file(100, list(10, newLedger('b'))), owner)).rejects.toBe(lost);
		expect([await ledgersOf('b'), (await imports().list()).length]).toEqual([[0, 0], had]);
		expect(await books.trial(EVE)).toEqual(stood);
	});

	it('makes its ledgers once when the same file is sent twice at the same moment', async () => {
		const twice = file(500, list(50, newLedger('c')));
		const answers = await Promise.allSettled([1, 2].map(() => imports().bringIn(twice, owner)));
		expect(answers.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
		const refused = answers.find((a) => a.status === 'rejected') as PromiseRejectedResult;
		expect(await refusal(Promise.reject(refused.reason))).toBe('import_already_brought_in');
		expect(await ledgersOf('c')).toEqual([50, 50]);
	});

	it('shares a ledger with another import that brings its name in at the same moment', async () => {
		const first = file(500, list(50, newLedger('d')));
		const second = file(1_000, list(50, newLedger('d', 20)));
		// The second comes in whole once the first knows what it has to make, and before it makes any.
		meanwhile(MongoGeneralLedgerRepository.prototype, 'addLedgers', 'before', () =>
			imports().bringIn(second, owner),
		);
		expect((await imports().bringIn(first, owner)).ledgersMade).toEqual([]);
		expect([await ledgersOf('d'), (await books.trial(EVE))['Expense d 7']]).toEqual([[50, 50], rs(30)]);
	});

	it('takes a file split in two one after the other, and gives each back in turn', async () => {
		const before = await books.trial(EVE);
		const [first, second] = [file(100, list(10, newLedger('e'))), file(200, list(10, newLedger('f', 20)))];
		const kept = [await imports().bringIn(first, owner), await imports().bringIn(second, owner)];
		for (const part of [first, second])
			expect(await refusal(imports().bringIn(part, owner))).toBe('import_already_brought_in');
		expect((await books.trial(EVE))['Expense f 3']).toBe(rs(20));
		// The later one first: while it stands, entries have been posted since the earlier one.
		expect(await refusal(imports().undo(kept[0]?.id as string, owner))).toBe('import_books_in_use');
		for (const { id } of kept.reverse()) expect((await imports().undo(id, owner)).undoneAt).not.toBeNull();
		expect(await books.trial(EVE)).toEqual(before);
	});

	it('keeps an import when somebody posts an entry just after it was found unused', async () => {
		const { id } = await imports().bringIn(file(100, list(10, newLedger('g'))), owner);
		meanwhile(MongoGeneralLedgerRepository.prototype, 'listVouchers', 'after', () =>
			spend(['Expense g 1'], '2026-05-05'),
		);
		expect(await refusal(imports().undo(id, owner))).toBe('import_books_in_use');
		expect((await books.trial(EVE))['Expense g 1']).toBe(rs(10));
	});

	/** An entry posted at this very moment, and what came of it within a second. */
	const beside = async (posted: Promise<void>) => [
		posted,
		await Promise.race([
			posted.then(() => 'posted'),
			new Promise<string>((goOn) => setTimeout(() => goOn('waits'), 1_000)),
		]),
	];

	it('keeps an import when an entry of a later month comes while its undo is being saved, and the entry needn’t wait', async () => {
		const { id } = await imports().bringIn(file(300, list(10, newLedger('h', 30))), owner);
		let entry: unknown[] = [];
		// Its number comes from another year's counter, and nobody has posted in that month before.
		meanwhile(MongoBooksImportRepository.prototype, 'save', 'before', async () => {
			entry = await beside(spend(['Expense h 1'], '2026-09-05'));
		});
		expect(await refusal(imports().undo(id, owner))).toBe('import_books_in_use');
		expect(entry[1]).toBe('posted');
		expect((await books.trial(EVE))['Expense h 1']).toBe(rs(30));
		expect((await books.trial('2026-09-05'))['Expense h 1']).toBe(rs(35));
	});

	it('posts an entry after the undo when it comes as the undo ends', async () => {
		const { id } = await imports().bringIn(file(300, list(10, newLedger('k', 30))), owner);
		let entry: unknown[] = [];
		meanwhile(MongoBooksImportRepository.prototype, 'save', 'before', async () => {
			// The next turns taken are those of every month, the last thing before the undo is saved.
			meanwhile(MongoCashRepository.prototype, 'takeTurns', 'after', async () => {
				entry = await beside(spend(['Expense k 1'], '2026-05-05'));
			});
		});
		expect((await imports().undo(id, owner)).undoneAt).not.toBeNull();
		expect(entry[1]).toBe('waits');
		await entry[0];
		expect((await books.trial('2026-05-05'))['Expense k 1']).toBe(rs(5));
	});

	/** What was spent on each of these ledgers, typed a hundred lines at a time out of the owner's own pocket. */
	const spend = async (names: readonly string[], date: string) => {
		await books.load();
		for (let at = 0; at < names.length; at += 99) {
			const lines = names.slice(at, at + 99).map((name) => ({
				ledgerId: books.ledgerId(name),
				locationId: storeId,
				debitPaise: rs(5),
				creditPaise: 0,
			}));
			const paid = {
				ledgerId: books.ledgerId('Capital'),
				locationId: storeId,
				debitPaise: 0,
				creditPaise: rs(5) * lines.length,
			};
			await ledger().postByHand(
				JournalVoucherWrite.parse({
					kind: 'journal',
					date,
					narration: 'Spent by the owner',
					lines: [...lines, paid],
					idempotencyKey: key(),
				}),
				owner,
			);
		}
	};
	const used = list(MANY, (i) => `Expense a ${i}`);

	it('closes a year in which more ledgers were used than anybody types', async () => {
		await spend(used, '2027-03-10');
		const years = service(app, YearCloseService);
		await years.confirm('2026-27', { profitChoice: null, accruals: true, suspenseNote: 'Looked into' }, owner);
		await years.stockNotCounted('2026-27', { locationId: null, reason: 'None kept' }, owner);
		await years.postClosing('2026-27', owner);
		const [voucher] = await ledger().vouchersOfSource('yearClose', '2026-27');
		expect(voucher?.lines.length).toBeGreaterThan(MANY);
	});

	// Last: from here on the company is a partnership, and the months are locked by the conversion.
	it('converts a company in the middle of a year with as many ledgers used', async () => {
		await spend(used, '2027-04-10');
		const convert = service(app, ConvertService);
		const lastDay = '2027-04-30';
		const { rows } = await convert.preview({ kind: 'partnership', lastDay }, owner);
		const write = ConvertWrite.parse({
			kind: 'partnership',
			lastDay,
			mapping: rows.map(({ from }) => ({ from, to: { newName: 'Partner A' } })),
		});
		await convert.convert(write, owner);
		const after = await books.trial('2027-05-01');
		expect([after['Capital'] ?? 0, after['Expense a 7'] ?? 0]).toEqual([0, 0]);
	});
});
