import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AssetCorrection,
	AssetDisposal,
	BankAccountWrite,
	CompanyProfileWrite,
	ExpenseBillWrite,
	type FixedAsset,
	FixedAssetWrite,
	GstRegistrationWrite,
	LocationWrite,
	ShopDetailsWrite,
	SupplierWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AssetsService } from '../src/assets/assets.service';
import { BanksService } from '../src/banks/banks.service';
import { CompanyService } from '../src/company/company.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { Books, bootOn, canRun, gstin, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('assets_problem_', 'undo_problem_', 'eb_problem_');

/**
 * Fixed assets on the real books (audit A-18, A-19): the whole API on a test database of its own. An asset sold, sold
 * again after an undo, corrected, and taken out with its bill, each pressed twice at the same moment: one voucher, one
 * change of the register, and the register tied to the books to the paisa after every step.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s26_assets_test -- pnpm --filter @saha-textile/api exec vitest run test/asset-disposal-replica-set.test.ts
 */
const PAN = 'AAAPS4321Q';
const GSTIN = gstin('19', PAN);
const TODAY = '2026-11-20';
/** ₹1,00,000 with a ₹5,000 residual over 36 months: ₹2,638.89 a month. */
const MONTH = 263_889;

describe.skipIf(!canRun())('fixed assets leaving the books', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { store: '', bank: '', supplier: '', repairs: '' };
	const assets = () => service(app, AssetsService);

	beforeAll(async () => {
		app = await bootOn('saha_textile_s26_assets_test');
		books = new Books(app);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'Saha Textile (assets)',
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: '2026-04-01',
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 0 },
			}),
			OWNER_ID,
			true,
			null,
		);
		const registration = await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: GSTIN,
				legalName: 'Saha Textile (assets)',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_assets',
		);
		ids.store = (
			await service(app, LocationsService).create(
				LocationWrite.parse({
					name: 'Asset store',
					shortCode: 'AST',
					warehouse: true,
					store: true,
					address: '2 Hatibagan Road',
					pin: '700004',
					stateCode: '19',
					city: 'Kolkata',
					gstRegistrationId: registration.id,
				}),
				OWNER_ID,
			)
		).id;
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({
				legalName: 'Saha Textile (assets)',
				gstin: GSTIN,
				address: '2 Hatibagan Road',
				city: 'Kolkata',
				pin: '700004',
			}),
			OWNER_ID,
			{ canEdit: true },
		);
		await service(app, LedgerService).setUpBooks(OWNER_ID);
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
		ids.supplier = (
			await service(app, SuppliersService).create(
				SupplierWrite.parse({
					legalName: 'Sen Machines',
					shortName: 'SM',
					kind: 'regular',
					gstin: gstin('19', 'AAFFS1234C'),
					stateCode: '19',
					address: { line: 'Jadavpur', city: 'Kolkata', pin: '700032' },
					paymentTermsDays: 15,
				}),
				OWNER_ID,
			)
		).id;
		await books.load();
		ids.bank = books.ledgerId('HDFC current account');
		ids.repairs = books.ledgerId('Legal and professional fees');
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

	const saleOn = (day: string, asset: FixedAsset, over: Record<string, unknown> = {}) =>
		AssetDisposal.parse({
			on: day,
			proceedsINR: 40_000,
			receivedInLedgerId: ids.bank,
			sale: {
				invoiceNumber: 'AST/1',
				buyerName: 'Rina Das',
				stateCode: '19',
				hsn: '84713010',
				gstRatePct: 18,
			},
			version: asset.version,
			...over,
		});

	/** The register against the books on a day: no difference on any ledger, nor on the depreciation taken. */
	const tied = async (day: string) => {
		const tie = await assets().ledgerTie(day, owner);
		expect(tie.ledgers.filter((row) => row.differencePaise !== 0)).toEqual([]);
		expect(tie.accumulated?.differencePaise ?? 0).toBe(0);
	};

	const again = async (id: string) => assets().get(id);
	/** Two presses at once: how many went through, and what the other was told. */
	const twice = async (work: () => Promise<unknown>) => {
		const runs = await raceAtOnce(2, work);
		const codes = await Promise.all(
			runs.filter((run) => !run.ok).map((run) => refusal(Promise.reject((run as { error: unknown }).error))),
		);
		return { through: runs.filter((run) => run.ok).length, codes };
	};

	it('posts a sale once however many times it is pressed, and the books carry its loss and its GST', async () => {
		const computer = await buy('Billing computer');
		expect(computer.tag).toBe('FA-0001');
		for (const month of ['2026-08', '2026-09', '2026-10']) await assets().post(month, owner);
		await tied('2026-10-31');
		// 12 November: 12 of 30 days of the month.
		const part = Math.round((MONTH * 12) / 30);
		const taken = 3 * MONTH + part;
		const write = saleOn('2026-11-12', await again(computer.id));
		expect(await assets().disposalPreview(computer.id, write, owner)).toMatchObject({
			depreciationPaise: part,
			bookValuePaise: rs(100_000) - taken,
			receivedPaise: rs(47_200),
		});
		const { through, codes } = await twice(() => assets().dispose(computer.id, write, owner));
		expect(through).toBe(1);
		expect(['fixed_asset_changed', 'fixed_asset_disposed']).toContain(codes[0]);
		const sold = await again(computer.id);
		expect(sold).toMatchObject({ status: 'disposed', disposalRuns: 1, depreciatedThrough: '2026-11' });
		expect(sold.disposal).toMatchObject({ bookedOn: '2026-11-12', gstRegistrationId: 'gst_assets' });
		expect(await books.trial(TODAY)).toEqual({
			'HDFC current account': rs(-100_000 + 47_200),
			Depreciation: taken,
			'Output CGST': rs(-3_600),
			'Output SGST': rs(-3_600),
			'Profit or loss on sale of assets': rs(100_000) - taken - rs(40_000),
		});
		await tied('2026-10-31');
		await tied(TODAY);
	});

	it('undoes it once, then sells it again under a key of its own', async () => {
		const [sold] = await assets().list();
		const id = (sold as FixedAsset).id;
		const undo = { reason: 'Wrong price typed', version: (sold as FixedAsset).version };
		const { through } = await twice(() => assets().undoDisposal(id, undo, owner));
		expect(through).toBe(1);
		const back = await again(id);
		expect(back).toMatchObject({
			status: 'active',
			disposal: null,
			accumulatedPaise: 3 * MONTH,
			depreciatedThrough: '2026-10',
		});
		expect(await books.trial(TODAY)).toEqual({
			'HDFC current account': rs(-100_000),
			Computers: rs(100_000),
			'Accumulated depreciation': -3 * MONTH,
			Depreciation: 3 * MONTH,
		});
		const scrapped = await assets().dispose(
			id,
			AssetDisposal.parse({ on: '2026-11-20', proceedsINR: 0, version: back.version }),
			owner,
		);
		expect(scrapped.disposalRuns).toBe(2);
		const part = Math.round((MONTH * 20) / 30);
		expect(await books.trial(TODAY)).toEqual({
			'HDFC current account': rs(-100_000),
			Depreciation: 3 * MONTH + part,
			'Profit or loss on sale of assets': rs(100_000) - 3 * MONTH - part,
		});
		await tied(TODAY);
	});

	it('moves an asset entered by mistake to its right ledger once, with its depreciation taken back', async () => {
		const contract = await buy('Annual maintenance contract', { costINR: 36_000, residualINR: 0 });
		// It joined after August to October were posted: November charges the four months, the others posted stay.
		// A month is charged on its last day at the earliest.
		vi.setSystemTime(new Date('2026-11-30T06:00:00.000Z'));
		const run = await assets().preview('2026-11');
		expect(run.rows).toMatchObject([{ tag: contract.tag, fromMonth: '2026-08', thisMonthPaise: 4 * 100_000 }]);
		const before = await books.trial(TODAY);
		await assets().post('2026-11', owner);
		const charged = await again(contract.id);
		const write = AssetCorrection.parse({
			on: TODAY,
			ledgerId: ids.repairs,
			reason: 'It is a yearly service contract',
			version: charged.version,
		});
		const { through } = await twice(() => assets().correct(contract.id, write, owner));
		expect(through).toBe(1);
		expect(await again(contract.id)).toMatchObject({
			status: 'cancelled',
			cancellation: { kind: 'not_an_asset', ledgerId: ids.repairs },
		});
		// November's run is dated the 30th; the correction the 20th: read past both.
		const after = await books.trial('2026-11-30');
		expect(after).toEqual({
			...Object.fromEntries(Object.entries(before).filter(([name]) => name !== 'Computers')),
			'Legal and professional fees': rs(36_000),
		});
		await tied('2026-11-30');
	});

	it('lets a bill and its untouched asset go together, and one of a cancel and a depreciation run at once', async () => {
		const bills = service(app, ExpenseBillsService);
		const billed = async (billNumber: string) => {
			const draft = await bills.create(
				ExpenseBillWrite.parse({
					supplierId: ids.supplier,
					billNumber,
					billDate: '2026-11-18',
					locationId: ids.store,
					lines: [
						{
							expenseLedgerId: '',
							what: 'Sewing machine',
							sac: '8452',
							taxableINR: 50_000,
							gstRatePct: 18,
							asset: { categoryKey: 'plant', putToUseOn: '2026-11-18' },
						},
					],
				}),
			);
			return bills.post(draft.id, owner);
		};
		const before = await books.trial('2026-11-30');
		const wrong = await billed('SM/1');
		await bills.cancel(wrong.id, 'Entered twice', owner);
		expect(await again((wrong.assets ?? [])[0]?.id ?? '')).toMatchObject({
			status: 'cancelled',
			cancellation: { kind: 'bill_cancelled' },
		});
		expect(await books.trial('2026-11-30')).toEqual(before);
		// December's run and the cancel of the bill at the same moment: whichever is first, the other is refused.
		vi.setSystemTime(new Date('2026-12-31T06:00:00.000Z'));
		const raced = await billed('SM/2');
		const machine = (raced.assets ?? [])[0]?.id ?? '';
		const steps: (() => Promise<unknown>)[] = [
			() => bills.cancel(raced.id, 'Entered twice', owner),
			() => assets().post('2026-12', owner),
		];
		const [cancel, run] = await raceAtOnce(2, (index) => (steps[index] as () => Promise<unknown>)());
		const left = await again(machine);
		expect([cancel?.ok, run?.ok]).toEqual(left.status === 'cancelled' ? [true, false] : [false, true]);
		if (left.status === 'active') {
			expect(left.charges.map((charge) => charge.month)).toEqual(['2026-11', '2026-12']);
			expect(await refusal(bills.cancel(raced.id, 'Entered twice', owner))).toBe(
				'expense_bill_asset_depreciated',
			);
		}
		await tied('2026-12-31');
	});
});
