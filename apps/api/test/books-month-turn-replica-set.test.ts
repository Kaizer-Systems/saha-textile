import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoCashRepository,
	MongoGeneralLedgerRepository,
	MongoNumberAllocator,
	MongoPeriodLockRepository,
	MongoTransactionManager,
	MongoYearCloseRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	BOOK_PARTS,
	CompanyProfileWrite,
	GstRegistrationWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	JournalVoucherWrite,
	LocationWrite,
	PeriodLockWrite,
	ShopDetailsWrite,
	VoucherEdit,
} from '@saha-textile/contracts';
import { booksMonthTurn, monthsBetween, periodStateOf } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { YearCloseService } from '../src/ledger/year-close';
import { LocationsService } from '../src/locations/locations.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { bootOn, Books, canRun, gstin, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';

/**
 * An entry never lands in a month just shut, in one whose return was just filed, or in a year just closed: the entry,
 * the shutting and the filing each take the month's turn, on the whole API and the replica set. Whichever is first is
 * whole; the other starts again on what it left.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_month_turn_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/books-month-turn-replica-set.test.ts
 */
const DATABASE = 'saha_textile_month_turn_test';
const PAN = 'AAAPS4321Q';
const GSTIN = gstin('19', PAN);
const GST = 'gst_month';
const YEAR = '2026-27';
/** Longer than a save takes, shorter than a step waits for another. */
const A_MOMENT_MS = 1_500;

describe.skipIf(!canRun())('an entry and the shutting of its month at the same moment', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));
	const ledger = () => service(app, LedgerService);
	const years = () => service(app, YearCloseService);
	const transactions = new MongoTransactionManager();
	const locks = new MongoPeriodLockRepository();
	const turns = async (month: string) => new MongoCashRepository().turnsTaken(booksMonthTurn(month));

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2027-04-20');
		const legalName = 'Saha Textile (month turn)';
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName,
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: '2027-03-01',
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 0 },
			}),
			OWNER_ID,
			true,
			null,
		);
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: GSTIN,
				legalName,
				terms: { from: '2027-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => GST,
		);
		const place = { address: '2 Hatibagan Road', city: 'Kolkata', pin: '700004' };
		const store = LocationWrite.parse({
			...place,
			name: 'One store',
			shortCode: 'ONE',
			warehouse: false,
			store: true,
			stateCode: '19',
			gstRegistrationId: GST,
		});
		storeId = (await service(app, LocationsService).create(store, OWNER_ID)).id;
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({ ...place, legalName, gstin: GSTIN }),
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

	const rent = (date: string, amountINR: number) => ({
		kind: 'journal' as const,
		date,
		narration: 'Rent owed',
		lines: [
			{ ledgerId: books.ledgerId('Rent'), locationId: storeId, debitPaise: rs(amountINR), creditPaise: 0 },
			{ ledgerId: books.ledgerId('Audit fees'), locationId: storeId, debitPaise: 0, creditPaise: rs(amountINR) },
		],
	});
	/** An entry a person types. */
	const typed = (date: string, amountINR: number) =>
		ledger().postByHand(JournalVoucherWrite.parse({ ...rent(date, amountINR), idempotencyKey: key() }), owner);
	/** An invoice's own entry, which nobody waits on. */
	const invoiced = (date: string, id: string) =>
		transactions.withTransaction((context) =>
			ledger().post(
				{
					date,
					narration: `Invoice ${id}`,
					source: { type: 'taxInvoice', id },
					idempotencyKey: `taxInvoice:${id}`,
					late: 'automatic',
					lines: [
						{ ledger: { id: books.ledgerId('Rent') }, locationId: storeId, debitPaise: rs(1_050) },
						{ ledger: { role: 'sales' }, locationId: storeId, creditPaise: rs(1_000) },
						{ ledger: { role: 'output_cgst' }, locationId: storeId, creditPaise: rs(25) },
						{ ledger: { role: 'output_sgst' }, locationId: storeId, creditPaise: rs(25) },
					],
				},
				context,
				OWNER_ID,
			),
		);
	const setMonths = (months: readonly string[], state: 'open' | 'locked') =>
		ledger().lockPeriods(
			PeriodLockWrite.parse({ months, parts: [...BOOK_PARTS], state, reason: 'Checked' }),
			owner,
		);
	const shut = (month: string) => setMonths([month], 'locked');
	const stateOf = async (month: string) => periodStateOf(await locks.list(), month, 'journal');
	/** Somebody's step done whole right after the entry read which months are shut. */
	const onceRead = (change: () => Promise<unknown>) =>
		meanwhile(MongoPeriodLockRepository.prototype, 'list', 'after', change);
	/** The same after everything is read and judged, when the entry is about to take its number. */
	const onceNumbered = (change: () => Promise<unknown>) =>
		meanwhile(MongoNumberAllocator.prototype, 'issue', 'before', change);

	it('never closes a year on figures an entry has moved since they were checked', async () => {
		await typed('2027-03-10', 10_000);
		await years().confirm(YEAR, { profitChoice: null, accruals: true, suspenseNote: null, revision: 0 }, owner);
		await years().stockNotCounted(YEAR, { locationId: null, reason: 'No stock was kept that year' }, owner);
		const open = (await years().view(YEAR)).checks.filter(({ state }) => state === 'attention');
		expect(open.map(({ key }) => key)).toEqual(['closing']);
		await years().postClosing(YEAR, owner);
		expect((await years().view(YEAR)).canClose).toBe(true);
		meanwhile(YearCloseService.prototype, 'view', 'after', () => typed('2027-03-20', 5_000));
		expect(await refusal(years().close(YEAR, owner))).toBe('year_close_checks_open');
		expect([(await years().view(YEAR)).closedAt, await stateOf('2027-03')]).toEqual([null, 'open']);
		// Posted again on what the books hold now, the year closes, its months with it.
		await years().postClosing(YEAR, owner);
		expect((await years().view(YEAR)).canClose).toBe(true);
	});

	it('opens no month of a year being closed, whose months were all locked by hand before', async () => {
		await setMonths(monthsBetween('2026-04', '2027-03'), 'locked');
		at('2027-04-21');
		// The year reads as open to who opens the month; the close then writes the locks that stand once more.
		meanwhile(MongoYearCloseRepository.prototype, 'list', 'after', () => years().close(YEAR, owner));
		expect(await refusal(setMonths(['2027-03'], 'open'))).toBe('period_lock_changed');
		expect((await years().view(YEAR)).closedAt).not.toBeNull();
		expect([await stateOf('2026-04'), await stateOf('2027-03')]).toEqual(['locked', 'locked']);
		expect(await refusal(typed('2027-03-25', 700))).toBe('voucher_problem:period_locked');
	});

	it('moves an invoice’s entry to the first open month when its return is filed meanwhile', async () => {
		at('2027-05-12');
		const returns = service(app, GstReturnsService);
		const draft = await returns.prepare(
			GstReturnPrepare.parse({ gstRegistrationId: GST, returnType: 'GSTR-1', month: '2027-04' }),
			owner,
		);
		const checked = await returns.step(draft.id, { to: 'checked', version: draft.version }, owner);
		await returns.step(draft.id, { to: 'approved', version: checked.version }, owner);
		onceNumbered(() =>
			ledger().markFiled(
				GstReturnFilingWrite.parse({
					gstRegistrationId: GST,
					returnType: 'GSTR-1',
					month: '2027-04',
					arn: 'AA1905271234567',
					filedOn: '2027-05-11',
				}),
				owner,
			),
		);
		const voucher = await invoiced('2027-04-12', 'inv_1');
		expect(voucher).toMatchObject({ date: '2027-05-01', ownDate: '2027-04-12' });
	});

	it('refuses an entry a person types into a month locked meanwhile', async () => {
		at('2027-07-05');
		onceRead(() => shut('2027-05'));
		expect(await refusal(typed('2027-05-20', 900))).toBe('voucher_problem:period_locked');
		expect(await stateOf('2027-05')).toBe('locked');
	});

	it('moves an automatic entry to the first open month when its own is locked meanwhile', async () => {
		onceRead(() => shut('2027-06'));
		expect(await invoiced('2027-06-12', 'inv_2')).toMatchObject({ date: '2027-07-01', ownDate: '2027-06-12' });
		expect((await books.trial('2027-06-30'))['Output CGST']).toBe(-rs(25));
	});

	/** Shuts the month while an entry is being saved in it: `early` when it was shut before that entry was. */
	const shutWhileSaving = (month: string) => {
		const shutting: { early: boolean; all: Promise<unknown> } = { early: false, all: Promise.resolve() };
		meanwhile(MongoGeneralLedgerRepository.prototype, 'insertVoucher', 'before', async () => {
			shutting.all = shut(month);
			shutting.early = await Promise.race([
				shutting.all.then(() => true),
				new Promise<boolean>((done) => setTimeout(() => done(false), A_MOMENT_MS)),
			]);
		});
		return shutting;
	};

	it('shuts a month only once the entry being posted in it is saved', async () => {
		const shutting = shutWhileSaving('2027-07');
		const before = await turns('2027-07');
		const voucher = await typed('2027-07-02', 800);
		await shutting.all;
		expect([voucher.date, shutting.early, await stateOf('2027-07')]).toEqual(['2027-07-02', false, 'locked']);
		expect(await turns('2027-07')).toBe(before + 2);
	});

	it('takes the turns of both months an edit moves an entry between', async () => {
		at('2027-09-05');
		const first = await typed('2027-08-10', 600);
		const before = [await turns('2027-08'), await turns('2027-09')];
		const change = VoucherEdit.parse({
			...rent('2027-09-01', 600),
			idempotencyKey: key(),
			reason: 'It is September’s rent',
			expectedVersion: 1,
		});
		const moved = await ledger().edit(first.id, change, owner);
		expect(moved).toMatchObject({ number: first.number, version: 2, date: '2027-09-01' });
		const [august, september] = [await turns('2027-08'), await turns('2027-09')];
		expect([august > Number(before[0]), september > Number(before[1])]).toEqual([true, true]);
	});

	it('shuts a month only once the entry being moved out of it is saved', async () => {
		const again = await typed('2027-08-11', 650);
		const shutting = shutWhileSaving('2027-08');
		const change = VoucherEdit.parse({
			...rent('2027-09-02', 650),
			idempotencyKey: key(),
			reason: 'It is September’s rent too',
			expectedVersion: 1,
		});
		const moved = await ledger().edit(again.id, change, owner);
		await shutting.all;
		expect([moved.date, shutting.early, await stateOf('2027-08')]).toEqual(['2027-09-02', false, 'locked']);
	});
});
