import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AssetDisposal,
	BankAccountWrite,
	CompanyProfileWrite,
	type FixedAsset,
	FixedAssetCreate,
	FixedAssetWrite,
	LocationWrite,
	PeriodLockWrite,
} from '@saha-textile/contracts';
import type { CompanyRepository, TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AssetUndoService } from '../src/assets/asset-undo.service';
import { AssetsService } from '../src/assets/assets.service';
import { BanksService } from '../src/banks/banks.service';
import { CompanyService } from '../src/company/company.service';
import { COMPANY_REPOSITORY, TRANSACTION_MANAGER } from '../src/infra/tokens';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { Books, bootOn, canRun, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('assets_problem_', 'undo_problem_', 'eb_problem_');

/**
 * What the asset register posted, taken back on the real books: entries older than the books (V-14), a month's
 * depreciation, a purchase, each pressed twice at the same moment, with the register tied to the books after each one.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s26_undo_test -- pnpm --filter @saha-textile/api exec vitest run test/asset-undo-replica-set.test.ts
 */
const PAN = 'AAAPS4321Q';
const START = '2026-04-01';
const EVE = '2026-03-31';
const TODAY = '2026-11-20';
/** ₹1,00,000 with a ₹5,000 residual over 36 months: ₹2,638.89 a month. */
const MONTH = 263_889;

describe.skipIf(!canRun())('what the asset register posted, taken back', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { store: '', bank: '', computer: '' };
	const assets = () => service(app, AssetsService);
	const undo = () => service(app, AssetUndoService);
	const ledger = () => service(app, LedgerService);
	const company = () => app.get<CompanyRepository>(COMPANY_REPOSITORY);

	beforeAll(async () => {
		app = await bootOn('saha_textile_s26_undo_test');
		books = new Books(app);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-04-05T06:00:00.000Z'));
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'Saha Textile (undo)',
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: '2025-04-01',
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 0 },
			}),
			OWNER_ID,
			true,
			null,
		);
		ids.store = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Undo store',
					shortCode: 'UND',
					warehouse: true,
					store: true,
					address: '2 Hatibagan Road',
					pin: '700004',
					stateCode: '19',
					city: 'Kolkata',
				}),
				OWNER_ID,
			)
		).id;
		await ledger().setUpBooks(OWNER_ID);
		await service(app, BanksService).add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'HDFC0000002',
				bankName: 'HDFC Bank',
				holder: 'Saha Textile',
				number: '50200087654321',
				shortName: 'HDFC current account',
				locationId: ids.store,
				locationIds: [ids.store],
			}),
			owner,
		);
		await books.load();
		ids.bank = books.ledgerId('HDFC current account');
		// The app is composed but never started here, so the register is told by hand to follow the ledger.
		undo().onModuleInit();
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const buy = (name: string, over: Record<string, unknown> = {}) =>
		assets().create(
			FixedAssetWrite.parse({
				name,
				categoryKey: 'computers',
				locationId: ids.store,
				costINR: 100_000,
				putToUseOn: '2026-08-10',
				lifeMonths: 36,
				residualINR: 5_000,
				taxRatePct: 40,
				acquisition: { kind: 'post', ledgerId: ids.bank },
				...over,
			}),
			owner,
		);
	const tie = (day: string) => assets().ledgerTie(day, owner);
	/** The register against the books on a day: no difference on any ledger, nor on the depreciation taken. */
	const tied = async (day: string) => {
		const found = await tie(day);
		expect(found.ledgers.filter((row) => row.differencePaise !== 0)).toEqual([]);
		expect(found.accumulated?.differencePaise ?? 0).toBe(0);
	};
	const again = (id: string) => assets().get(id);
	const twice = async (work: () => Promise<unknown>) => {
		const runs = await raceAtOnce(2, work);
		const codes = await Promise.all(
			runs.filter((run) => !run.ok).map((run) => refusal(Promise.reject((run as { error: unknown }).error))),
		);
		return { through: runs.filter((run) => run.ok).length, codes };
	};
	const month = (of: string, reason = 'Posted too early') => undo().undoMonth(of, { reason }, owner);

	it('lists the entries older than the books, and reversing each on their eve leaves the register and the books equal', async () => {
		const computer = await buy('Old computer', { putToUseOn: '2026-01-10' });
		ids.computer = computer.id;
		for (const of of ['2026-01', '2026-02', '2026-03']) await assets().post(of, owner);
		// The books are then started on 1 April, their opening balances holding the same computer and its depreciation.
		const profile = await company().getProfile();
		if (!profile) throw new Error('no company profile');
		await company().saveProfile({ ...profile, booksStartOn: START }, profile.updatedAt);
		const line = (name: string, paise: number) => ({
			ledger: { id: books.ledgerId(name) },
			locationId: ids.store,
			...(paise > 0 ? { debitPaise: paise } : { creditPaise: -paise }),
		});
		await books.load();
		await app.get<TransactionManagerPort>(TRANSACTION_MANAGER).withTransaction((context) =>
			ledger().post(
				{
					kind: 'opening',
					date: EVE,
					narration: 'Opening balances',
					source: { type: 'import', id: 'opening', number: null },
					idempotencyKey: 'test:opening',
					lines: [
						line('Computers', rs(100_000)),
						line('Accumulated depreciation', -3 * MONTH),
						line('HDFC current account', 3 * MONTH - rs(100_000)),
					],
				},
				context,
			),
		);
		expect((await tie(EVE)).accumulated).toMatchObject({ registerPaise: 0, booksPaise: 6 * MONTH });

		const list = await ledger().vouchersBeforeBooks({ page: 1, pageSize: 25 });
		expect(list).toMatchObject({ total: 4, booksStartOn: START });
		const write = (id: string) => ({
			date: EVE,
			reason: 'The opening balances hold it',
			idempotencyKey: `eve-${id}`,
		});
		const [first, ...rest] = list.items;
		if (!first) throw new Error('nothing listed');
		// Pressed twice at once with one key: the same reversal answers both, and the asset moves once.
		const pressed = await raceAtOnce(2, () => ledger().reverseEntry(first.id, write(first.id), owner));
		const made = pressed.flatMap((run) => (run.ok ? [run.value.id] : []));
		expect(made.length).toBeGreaterThan(0);
		expect(new Set(made).size).toBe(1);
		for (const voucher of rest) await ledger().reverseEntry(voucher.id, write(voucher.id), owner);

		expect(await again(computer.id)).toMatchObject({
			status: 'active',
			accumulatedPaise: 3 * MONTH,
			depreciatedThrough: '2026-03',
			depreciationBeforeBooksINR: (3 * MONTH) / 100,
			charges: [],
			acquisitionVoucherId: null,
		});
		expect((await ledger().vouchersBeforeBooks({ page: 1, pageSize: 25 })).total).toBe(0);
		await tied(EVE);
		expect((await tie(EVE)).accumulated).toMatchObject({ registerPaise: 3 * MONTH, booksPaise: 3 * MONTH });
		// These books go on from April.
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		expect(await refusal(month('2026-03'))).toBe('depreciation_undo_before_books');
		await assets().post('2026-04', owner);
		await tied('2026-04-30');
	});

	it('undoes the latest month once however many times it is pressed, and posts it again under a key of its own', async () => {
		await assets().post('2026-05', owner);
		const before = await again(ids.computer);
		await assets().post('2026-06', owner);
		expect(await refusal(month('2026-05'))).toBe('depreciation_undo_latest_first');
		expect(await refusal(month('2026-07'))).toBe('depreciation_not_posted');
		const { through, codes } = await twice(() => month('2026-06'));
		expect(through).toBe(1);
		expect(['fixed_asset_changed', 'depreciation_not_posted', 'voucher_problem:already_reversed']).toContain(
			codes[0],
		);
		expect(await again(ids.computer)).toMatchObject({
			accumulatedPaise: before.accumulatedPaise,
			depreciatedThrough: '2026-05',
			charges: before.charges,
		});
		expect((await books.trial('2026-06-30'))['Accumulated depreciation']).toBe(-5 * MONTH);
		await tied('2026-06-30');
		expect((await assets().preview('2026-06')).voucherId).toBeNull();
		// Posted again by two people at once: one run.
		const runs = await twice(() => assets().post('2026-06', owner));
		expect(runs.through).toBe(1);
		expect((await books.trial('2026-06-30'))['Accumulated depreciation']).toBe(-6 * MONTH);
		await tied('2026-06-30');
		await month('2026-06', 'And once more');
		await assets().post('2026-06', owner);
		await tied('2026-06-30');
	});

	it('leaves a locked month as it is, and a month whose asset was sold since', async () => {
		const locked = (state: 'locked' | 'open', reason: string) =>
			ledger().lockPeriods(
				PeriodLockWrite.parse({ months: ['2026-06'], parts: ['journal'], state, reason }),
				owner,
			);
		await locked('locked', 'The quarter is settled');
		expect(await refusal(month('2026-06'))).toBe('depreciation_undo_month_locked');
		expect((await again(ids.computer)).depreciatedThrough).toBe('2026-06');
		await tied('2026-06-30');
		await locked('open', 'Opened again to test');
		const asset = await again(ids.computer);
		const sold = await assets().dispose(
			ids.computer,
			AssetDisposal.parse({ on: '2026-07-10', proceedsINR: 0, version: asset.version }),
			owner,
		);
		expect(await refusal(month('2026-06'))).toBe('depreciation_undo_asset_gone');
		await assets().undoDisposal(ids.computer, { reason: 'Not scrapped', version: sold.version }, owner);
		await month('2026-06');
		await assets().post('2026-06', owner);
		await tied('2026-06-30');
	});

	it('undoes a purchase once, only while nothing stands on it', async () => {
		const printer = await buy('Printer bought twice', { costINR: 20_000, residualINR: 1_000 });
		const before = await books.trial(TODAY);
		const write = { reason: 'Entered twice', version: printer.version };
		const { through, codes } = await twice(() => undo().undoPurchase(printer.id, write, owner));
		expect([
			through,
			codes.filter((code) => !/^(fixed_asset_(changed|cancelled)|voucher_problem:already_reversed)$/.test(code)),
		]).toEqual([1, []]);
		expect(await again(printer.id)).toMatchObject({
			status: 'cancelled',
			cancellation: { kind: 'purchase_undone', on: TODAY, reason: 'Entered twice' },
		});
		expect(await books.trial(TODAY)).toEqual({
			...before,
			Computers: (before['Computers'] ?? 0) - rs(20_000),
			'HDFC current account': (before['HDFC current account'] ?? 0) + rs(20_000),
		});
		await tied(TODAY);
		// The day before the undo both still hold it (the other computer was scrapped in the books until that same day).
		const [row] = (await tie('2026-11-19')).ledgers.filter((ledger) => ledger.name === 'Computers');
		expect(row).toMatchObject({ assets: 2, registerPaise: rs(120_000), booksPaise: rs(20_000) });

		const scrapped = await buy('Broken scanner', { costINR: 10_000, residualINR: 500, putToUseOn: '2026-11-02' });
		const gone = await assets().dispose(
			scrapped.id,
			AssetDisposal.parse({ on: '2026-11-10', proceedsINR: 0, version: scrapped.version }),
			owner,
		);
		const again2 = { reason: 'Try again', version: gone.version };
		expect(await refusal(undo().undoPurchase(scrapped.id, again2, owner))).toBe('asset_purchase_scrapped');
		const owned = await again(ids.computer);
		expect(await refusal(undo().undoPurchase(owned.id, { reason: 'Try it', version: owned.version }, owner))).toBe(
			'asset_purchase_in_books',
		);
	});

	it('adds one asset for one opening of the form, however many times it is sent (R5-15)', async () => {
		const before = await books.trial(TODAY);
		const { length } = await assets().list();
		const form = FixedAssetCreate.parse({
			name: 'Label printer',
			categoryKey: 'computers',
			locationId: ids.store,
			costINR: 30_000.5,
			putToUseOn: TODAY,
			lifeMonths: 36,
			residualINR: 1_500,
			taxRatePct: 40,
			acquisition: { kind: 'post', ledgerId: ids.bank },
			requestKey: `fixed-asset-${randomUUID()}`,
		});
		const [first, second] = await raceAtOnce(2, () => assets().add(form, owner));
		if (!first?.ok || !second?.ok) throw new Error('both presses are answered with the asset');
		expect(second.value.id).toBe(first.value.id);
		expect(first.value.id).toBe(`fa_${form.requestKey}`);
		expect((await assets().add(form, owner)).tag).toBe(first.value.tag);
		expect(await refusal(assets().add({ ...form, costINR: 31_000 }, owner))).toBe('asset_already_added');
		expect(await assets().list()).toHaveLength(length + 1);
		expect(await books.trial(TODAY)).toEqual({
			...before,
			Computers: (before['Computers'] ?? 0) + rs(30_000.5),
			'HDFC current account': (before['HDFC current account'] ?? 0) - rs(30_000.5),
		});
		const made = await assets().get(first.value.id);
		await undo().undoPurchase(made.id, { reason: 'Test only', version: made.version }, owner);
		await tied(TODAY);
	});

	it('charges an asset depreciated once a year in the last month of the books’ year, by the first month’s policy', async () => {
		const choose = (from: string) =>
			company()
				.getProfile()
				.then((profile) =>
					service(app, CompanyService).saveAssetFirstMonth(
						{ from, basis: 'by_days', expectedUpdatedAt: profile?.updatedAt ?? null },
						OWNER_ID,
						true,
					),
				);
		expect(await refusal(choose('2026-11-19'))).toBe('asset_first_month_past');
		await choose(TODAY);
		// Put to use on the 20th: 11 of November's 30 days, then whole months; the older computer keeps whole months.
		const yearly = await buy('Yearly machine', { putToUseOn: TODAY, run: 'yearly' });
		vi.setSystemTime(new Date('2027-04-02T06:00:00.000Z'));
		for (const of of ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02'])
			await assets().post(of, owner);
		expect(await again(yearly.id)).toMatchObject({ accumulatedPaise: 0, depreciatedThrough: null });
		const run = await assets().post('2027-03', owner);
		const first = Math.round((MONTH * 11) / 30);
		expect(run.rows).toMatchObject([
			{ assetId: ids.computer, thisMonthPaise: MONTH, fromMonth: '2027-03' },
			{ assetId: yearly.id, fromMonth: '2026-11' },
		]);
		const charged = await again(yearly.id);
		expect(charged.charges).toHaveLength(5);
		expect(charged.charges[0]).toMatchObject({ month: '2026-11', chargedIn: '2027-03' });
		expect(Math.abs((charged.charges[0]?.paise ?? 0) - first)).toBeLessThanOrEqual(1);
		await tied('2027-03-31');
		await month('2027-03');
		const back: FixedAsset = await again(yearly.id);
		expect(back).toMatchObject({ accumulatedPaise: 0, depreciatedThrough: null, charges: [] });
		await tied('2027-03-31');
	});
});
