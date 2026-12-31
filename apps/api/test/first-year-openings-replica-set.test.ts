import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountModel,
	DATA_MIGRATIONS,
	MongoBankRepository,
	MongoCashRepository,
	MongoNumberAllocator,
	MongoPartyOpeningRepository,
	OpeningStockModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BankAccountWrite,
	BOOK_PARTS,
	BusinessWrite,
	CompanyProfileWrite,
	ConvertWrite,
	GstRegistrationWrite,
	ImportBringIn,
	ImportInput,
	JournalVoucherWrite,
	LocationWrite,
	PartyOpeningWrite,
	PeriodLockWrite,
	ShopDetailsWrite,
} from '@saha-textile/contracts';
import { monthsBetween } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { CompanyService } from '../src/company/company.service';
import { BooksImportService } from '../src/ledger/books-import';
import { ConvertService } from '../src/ledger/convert';
import { LedgerService } from '../src/ledger/ledger.service';
import { YearCloseService } from '../src/ledger/year-close';
import { LocationsService } from '../src/locations/locations.service';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { bootOn, Books, canRun, gstin, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { meanwhile } from './accuracy/meanwhile';

/**
 * What stood before the books started is final once their first year is closed. The books start on 1 April 2026, so it
 * stands on 31 March, in a month of no year of theirs. Whoever closes that year, or converts the company, takes that
 * month's turn too, on the whole API and the replica set: an opening balance or opening stock entered or undone at the
 * same moment is in the figures judged, or is refused.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_first_year_openings_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/first-year-openings-replica-set.test.ts
 */
const DATABASE = 'saha_textile_first_year_openings_test';
const PAN = 'AAAPS4321Q';
const START = '2026-04-01';
const EVE = '2026-03-31';
const YEAR = '2026-27';
const MONTHS = monthsBetween('2026-04', '2027-03');
/** Longer than a save takes, shorter than a step waits for another. */
const A_MOMENT_MS = 1_500;

describe.skipIf(!canRun())('the first year closed while what stood before it is entered', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const years = () => service(app, YearCloseService);
	const openings = () => service(app, PartyOpeningsService);
	const imports = () => service(app, BooksImportService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// The price zone every business belongs to until it is given another.
		await DATA_MIGRATIONS.find((row) => row.id.startsWith('0010'))?.up();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2027-04-20T06:00:00.000Z'));
		const legalName = 'Saha Textile (first year)';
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
				terms: { from: '2027-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_first_year',
		);
		const place = { address: '2 Hatibagan Road', city: 'Kolkata', pin: '700004' };
		const store = LocationWrite.parse({
			...place,
			name: 'One store',
			shortCode: 'ONE',
			warehouse: true,
			store: true,
			stateCode: '19',
			gstRegistrationId: 'gst_first_year',
		});
		storeId = (await service(app, LocationsService).create(store, OWNER_ID)).id;
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({ ...place, legalName, gstin: gstin('19', PAN) }),
			OWNER_ID,
			{ canEdit: true },
		);
		await service(app, LedgerService).setUpBooks(OWNER_ID);
		await addCatalogue();
		books = new Books(app);
		await books.load();
		// The rent of the year, paid out of the owner's own pocket.
		await service(app, LedgerService).postByHand(
			JournalVoucherWrite.parse({
				kind: 'journal',
				date: '2027-03-10',
				narration: 'Rent the owner paid',
				lines: [
					{ ledgerId: books.ledgerId('Rent'), locationId: storeId, debitPaise: rs(10_000), creditPaise: 0 },
					{
						ledgerId: books.ledgerId('Capital'),
						locationId: storeId,
						debitPaise: 0,
						creditPaise: rs(10_000),
					},
				],
				idempotencyKey: key(),
			}),
			owner,
		);
		await years().confirm(YEAR, { profitChoice: null, accruals: true, suspenseNote: 'Looked into' }, owner);
		await years().stockNotCounted(YEAR, { locationId: null, reason: 'Counted at the start only' }, owner);
	}, 240_000);

	const setMonths = (months: readonly string[], state: 'open' | 'locked') =>
		service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({ months, parts: [...BOOK_PARTS], state, reason: 'Checked' }),
			owner,
		);
	/** Each case starts with the year ready to be closed, and its months open. */
	beforeEach(async () => {
		const { closedAt } = await years().view(YEAR);
		if (closedAt) await years().askReopen(YEAR, { reason: 'To go on with the next case' }, owner);
		await setMonths(MONTHS, 'open');
		if (!(await years().view(YEAR)).canClose) await years().postClosing(YEAR, owner);
		expect((await years().view(YEAR)).canClose).toBe(true);
	}, 60_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const close = () => years().close(YEAR, owner);
	const closed = async () => !!(await years().view(YEAR)).closedAt;
	/** Somebody's step done whole when an entry is judged and about to take its number. */
	const onceNumbered = (change: () => Promise<unknown>) =>
		meanwhile(MongoNumberAllocator.prototype, 'issue', 'before', change);
	/** Somebody's step done whole when a step has judged its months and is about to take their turns. */
	const onceTakingTurns = (change: () => Promise<unknown>) =>
		meanwhile(MongoCashRepository.prototype, 'takeTurns', 'before', change);
	/** Somebody's step done whole once a year's close, or a conversion, is judged and about to be saved. */
	const onceJudged = (change: () => Promise<unknown>) => {
		const ledger = service(app, LedgerService);
		const real = ledger.savedUnlessPosted.bind(ledger) as LedgerService['savedUnlessPosted'];
		let judged = 0;
		vi.spyOn(ledger, 'savedUnlessPosted').mockImplementation(((months, work) =>
			real(months, async () => {
				const save = await work();
				judged += 1;
				if (judged === 1) await change();
				return save;
			})) as LedgerService['savedUnlessPosted']);
		return () => judged;
	};

	let suppliers = 1_000;
	/** A supplier, and what they were owed the day before the books started. */
	const owedBefore = async (amountINR: number) => {
		suppliers += 1;
		const pan = `AABFN${suppliers}K`;
		const { id } = await service(app, BusinessesService).create(
			BusinessWrite.parse({
				legalName: `Nila Traders ${suppliers}`,
				businessType: 'other',
				kind: 'regular',
				gstin: gstin('19', pan),
				pan,
				stateCode: '19',
				registeredAddress: { line: '10 Sample Street', city: 'Kolkata', pin: '700016' },
				sellsToUs: true,
				supplier: { paymentTermsDays: 15, usesItemCodes: false },
				customer: { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 0 },
			}),
			OWNER_ID,
			true,
			true,
		);
		const opening = PartyOpeningWrite.parse({
			requestKey: key(),
			side: 'payable',
			kind: 'bill',
			number: `NT/${suppliers}`,
			date: '2026-02-10',
			dueOn: '2026-02-25',
			amountINR,
		});
		return { id, enter: () => openings().add(id, opening, owner) };
	};
	/** Balances brought in from the earlier books: what the owner had put in, and an advance given out of it. */
	const broughtIn = (amountINR: number) =>
		imports().bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: START,
				fileName: 'tally.csv',
				text: [
					'Ledger,Group,Debit,Credit',
					`Capital,Capital Account,,${amountINR}`,
					`Bela,Sundry Creditors,${amountINR},`,
				].join('\n'),
				locationId: storeId,
			}),
			owner,
		);

	it('enters no opening balance once the year is closed', async () => {
		const { enter } = await owedBefore(47_200);
		const before = await books.trial(EVE);
		onceNumbered(close);
		expect(await refusal(enter())).toBe('opening_year_closed');
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
	});

	it('judges the year again when an opening balance came in since its checks', async () => {
		const { enter } = await owedBefore(12_000);
		const judged = onceJudged(enter);
		await close();
		expect([judged(), await closed()]).toEqual([2, true]);
	});

	it('undoes no opening balance once the year is closed', async () => {
		const { id, enter } = await owedBefore(8_000);
		const opening = await enter();
		const before = await books.trial(EVE);
		onceNumbered(close);
		const undo = openings().undo(id, opening.id, { reason: 'Typed on the wrong party' }, owner);
		expect(await refusal(undo)).toBe('opening_year_closed');
		expect(await new MongoPartyOpeningRepository().get(opening.id)).toMatchObject({ status: 'standing' });
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
	});

	it('undoes no balances brought in once the year is closed', async () => {
		const { id } = await broughtIn(900);
		const before = await books.trial(EVE);
		onceTakingTurns(close);
		expect(await refusal(imports().undo(id, owner))).toBe('books_eve_shut');
		expect((await imports().list()).find((entry) => entry.id === id)?.undoneAt).toBeNull();
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
	});

	it('undoes them no more once the first month of the books is locked', async () => {
		const { id } = await broughtIn(950);
		onceTakingTurns(() => setMonths(['2026-04'], 'locked'));
		expect(await refusal(imports().undo(id, owner))).toBe('books_eve_shut');
	});

	it('adds no opening stock to a year closed first: the year waits, and is judged with it', async () => {
		const closing: { early: boolean; all: Promise<unknown> } = { early: false, all: Promise.resolve() };
		const judged = onceJudged(async () => undefined);
		onceNumbered(async () => {
			closing.all = close();
			closing.early = await Promise.race([
				closing.all.then(() => true),
				new Promise<boolean>((done) => setTimeout(() => done(false), A_MOMENT_MS)),
			]);
		});
		const { sku } = CATALOGUE.tant;
		const row = { row: 1, sku, quantity: 10, unitCostINR: 1_000, receivedOn: null, note: '' };
		await service(app, OpeningStockService).post([row], `opening-${key()}`, OWNER_ID);
		await closing.all;
		expect([closing.early, judged(), await closed()]).toEqual([false, 2, true]);
		expect(await OpeningStockModel.countDocuments({ on: EVE })).toBe(1);
	});

	it('brings no balances in once the year is closed: said at the check, and before anything is saved', async () => {
		await close();
		const before = await books.trial(EVE);
		const ledgers = async () => (await service(app, LedgerService).chart()).ledgers.length;
		const had = await ledgers();
		const file = { source: 'template_csv', text: 'Ledger,Group,Debit,Credit\nBela,Sundry Creditors,,500' } as const;
		// Whatever start day was typed, the next year's too.
		for (const startOn of [START, '2027-04-01'])
			expect(await refusal(imports().check(ImportInput.parse({ ...file, startOn })))).toBe('opening_year_closed');
		expect(await refusal(broughtIn(500))).toBe('opening_year_closed');
		expect([await books.trial(EVE), await ledgers(), await closed()]).toEqual([before, had, true]);
	});

	it('brings none in when the year is closed at the same moment', async () => {
		const before = await books.trial(EVE);
		const standing = (await imports().list()).length;
		onceNumbered(close);
		expect(await refusal(broughtIn(600))).toBe('opening_year_closed');
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
		expect(await imports().list()).toHaveLength(standing);
	});

	const bankOf = (number: string, openingINR: number, openingOn: string | null, shortName = `HDFC ${number}`) =>
		BankAccountWrite.parse({
			kind: 'current',
			ifsc: 'HDFC0000145',
			bankName: 'HDFC Bank',
			holder: 'Saha Textile',
			number,
			shortName,
			openingINR,
			openingOn,
		});
	const add = (...bank: Parameters<typeof bankOf>) => service(app, BanksService).add(bankOf(...bank), owner);
	/** The ledgers of the chart that carry a name. */
	const ledgersOf = async (name: string) =>
		(await service(app, LedgerService).chart()).ledgers.filter((ledger) => ledger.name === name);

	it('adds a bank account with no opening balance from before the books once the year is closed', async () => {
		const before = await books.trial(EVE);
		onceNumbered(close);
		expect(await refusal(add('50200011220001', 5_000, EVE))).toBe('opening_year_closed');
		// Closed by now: said before the account's ledger is made.
		expect(await refusal(add('50200011220002', 5_000, EVE))).toBe('opening_year_closed');
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
		expect(await service(app, BanksService).list(owner)).toMatchObject({ items: [] });
		// The account itself goes in: with nothing, or with what it holds on a day the books still take.
		await add('50200011220003', 0, null);
		await add('50200011220004', 5_000, '2027-04-05');
		const { items } = await service(app, BanksService).list(owner);
		expect(items.map((item) => item.balancePaise).sort()).toEqual([0, rs(5_000)]);
		expect([await books.trial(EVE), await closed()]).toEqual([before, true]);
		// The next case closes the year again, which asks for every bank account's statements.
		await BankAccountModel.deleteMany({});
	});

	it('gives a new bank account one ledger, whoever posts at the same moment and however often it is refused', async () => {
		const tea = () =>
			service(app, LedgerService).postByHand(
				JournalVoucherWrite.parse({
					kind: 'journal',
					date: '2027-04-06',
					narration: 'Tea for the shop',
					lines: [
						{ ledgerId: books.ledgerId('Rent'), locationId: storeId, debitPaise: rs(100), creditPaise: 0 },
						{
							ledgerId: books.ledgerId('Capital'),
							locationId: storeId,
							debitPaise: 0,
							creditPaise: rs(100),
						},
					],
					idempotencyKey: key(),
				}),
				owner,
			);
		// The entry takes the next number first, so the account's step is run a second time.
		onceNumbered(tea);
		const first = await add('50200011220005', 5_000, '2027-04-05', 'HDFC Tea');
		expect((await ledgersOf('HDFC Tea')).map((ledger) => ledger.id)).toEqual([first.ledgerId]);
		// Refused at its end, pressed again: the ledger made the first time is the account's.
		vi.spyOn(MongoBankRepository.prototype, 'insert').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(add('50200011220006', 0, null, 'HDFC Till')).rejects.toThrow('the server stopped');
		const [left] = await ledgersOf('HDFC Till');
		const again = await add('50200011220006', 0, null, 'HDFC Till');
		expect([again.ledgerId, (await ledgersOf('HDFC Till')).length]).toEqual([left?.id, 1]);
		// A second account of the same name has a ledger of its own.
		const second = await add('50200011220007', 0, null, 'HDFC Till');
		expect((await ledgersOf('HDFC Till')).map((ledger) => ledger.id)).toEqual([left?.id, second.ledgerId]);
		await BankAccountModel.deleteMany({});
	});

	it('leaves the ledger of a bank account as it is when somebody changed the account meanwhile', async () => {
		const banks = service(app, BanksService);
		const { id, version } = await add('50200011220008', 0, null, 'HDFC Shop');
		const named = (shortName: string) => ({ ...bankOf('50200011220008', 0, null, shortName), version });
		await banks.edit(id, named('HDFC Counter'), owner);
		await expect(banks.edit(id, named('HDFC Late'), owner)).rejects.toThrow('bank_account_changed');
		expect([(await ledgersOf('HDFC Counter')).length, await ledgersOf('HDFC Late')]).toEqual([1, []]);
		await BankAccountModel.deleteMany({});
	});

	// Last: from here on the company is a partnership, and the months are locked by the conversion.
	it('converts the company with the balances brought in since they were read', async () => {
		const convert = service(app, ConvertService);
		const lastDay = '2027-03-31';
		const { rows } = await convert.preview({ kind: 'partnership', lastDay }, owner);
		const write = ConvertWrite.parse({
			kind: 'partnership',
			lastDay,
			mapping: rows.map(({ from }) => ({ from, to: { newName: 'Partner A' } })),
		});
		// Refused first, as when entries keep coming: nothing is converted, and the ledger named stays for the next press.
		vi.spyOn(service(app, LedgerService), 'savedUnlessPosted').mockResolvedValueOnce(null);
		expect(await refusal(convert.convert(write, owner))).toBe('convert_books_changed');
		const [partner] = await ledgersOf('Partner A');
		vi.restoreAllMocks();
		const judged = onceJudged(() => broughtIn(700));
		await convert.convert(write, owner);
		// The owner's account is empty: what was brought in meanwhile has moved to the partner's with the rest.
		const after = await books.trial('2027-04-01');
		expect([judged(), after['Capital'] ?? 0]).toEqual([2, 0]);
		// Every row went to the one ledger of the name.
		expect([rows.length > 1, await ledgersOf('Partner A')]).toEqual([true, [partner]]);
		expect(await service(app, CompanyService).profile()).toMatchObject({ kind: 'partnership' });
	});
});
