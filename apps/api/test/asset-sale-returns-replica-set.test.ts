import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AssetDisposal,
	BankAccountWrite,
	CompanyProfileWrite,
	type FixedAsset,
	FixedAssetWrite,
	type GstReturnDraft,
	GstRegistrationWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	LocationWrite,
	ShopDetailsWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AssetsService } from '../src/assets/assets.service';
import { BanksService } from '../src/banks/banks.service';
import { CompanyService } from '../src/company/company.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { Books, bootOn, canRun, gstin, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('assets_problem_', 'undo_problem_', 'eb_problem_');

/**
 * Fixed assets sold with GST, on the real books: the whole API on a test database of its own. The output tax the
 * vouchers put in the books against GSTR-1 and GSTR-3B 3.1(a), to the paisa, with a sale undone before its return is
 * filed and one taken back with a credit note after, the credit note pressed twice at the same moment.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s27_assets_test -- pnpm --filter @saha-textile/api exec vitest run test/asset-sale-returns-replica-set.test.ts
 */
const PAN = 'AAAPS4321Q';
const GST = 'gst_assets';
const MUMBAI_BUYER = gstin('27', 'AAKFR1234M');

describe.skipIf(!canRun())('fixed assets sold with GST, in the returns', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { store: '', bank: '' };
	const assets = () => service(app, AssetsService);
	const returns = () => service(app, GstReturnsService);
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));

	beforeAll(async () => {
		app = await bootOn('saha_textile_s27_assets_test');
		books = new Books(app);
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-10-20');
		const legalName = 'Saha Textile (asset sales)';
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName,
				tradeName: 'Saha Textile',
				pan: PAN,
				booksStartOn: '2026-10-01',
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
				terms: { from: '2026-10-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => GST,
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
					gstRegistrationId: GST,
				}),
				OWNER_ID,
			)
		).id;
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({
				legalName,
				gstin: gstin('19', PAN),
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
		await books.load();
		ids.bank = books.ledgerId('HDFC current account');
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const buy = (name: string) =>
		assets().create(
			FixedAssetWrite.parse({
				name,
				categoryKey: 'computers',
				locationId: ids.store,
				costINR: 1_20_000,
				putToUseOn: '2026-10-02',
				lifeMonths: 36,
				residualINR: 5_000,
				taxRatePct: 40,
				acquisition: { kind: 'post', ledgerId: ids.bank },
			}),
			owner,
		);
	const sale = (asset: FixedAsset, day: string, priceINR: number, over: Record<string, unknown> = {}) =>
		AssetDisposal.parse({
			on: day,
			proceedsINR: priceINR,
			receivedInLedgerId: ids.bank,
			sale: {
				buyerName: 'Rina Das',
				stateCode: '19',
				hsn: '84713010',
				gstRatePct: 18,
				invoiceNumber: 'X1',
				...over,
			},
			version: asset.version,
		});
	const again = (id: string) => assets().get(id);
	const prepare = (returnType: 'GSTR-1' | 'GSTR-3B', month: string) =>
		returns().prepare(GstReturnPrepare.parse({ gstRegistrationId: GST, returnType, month }), owner);
	/** The draft checked by the accountant and approved: only then can it be marked filed. */
	const approve = async (draft: GstReturnDraft) => {
		const checked = await returns().step(draft.id, { to: 'checked', version: draft.version }, owner);
		return returns().step(draft.id, { to: 'approved', version: checked.version }, owner);
	};
	const file = (returnType: 'GSTR-1' | 'GSTR-3B', month: string, filedOn: string) =>
		service(app, LedgerService).markFiled(
			GstReturnFilingWrite.parse({ gstRegistrationId: GST, returnType, month, arn: 'AA1911262345678', filedOn }),
			owner,
		);
	/** What a day's books hold on the output ledgers: igst, cgst, sgst, credit positive. */
	const output = async (day: string) => {
		const trial = await books.trial(day);
		return ['Output IGST', 'Output CGST', 'Output SGST'].map((name) => -(trial[name] ?? 0) || 0);
	};
	/** GSTR-3B 3.1(a) as its portal file carries it, in paise. */
	const outward = async (month: string) => {
		const portal = (await prepare('GSTR-3B', month)).portal as {
			sup_details: { osup_det: { txval: number; iamt: number; camt: number; samt: number } };
		};
		const { iamt, camt, samt } = portal.sup_details.osup_det;
		return [iamt, camt, samt].map(rs);
	};

	const sold = { home: '', business: '', large: '', wrong: '' };

	it('refuses an invoice number before anything is posted', async () => {
		const asset = await buy('Billing computer');
		sold.home = asset.id;
		const told = (number: string) =>
			refusal(
				assets().disposalPreview(asset.id, sale(asset, '2026-10-10', 40_000, { invoiceNumber: number }), owner),
			);
		expect(await told('NIL')).toBe('asset_number_shape');
		expect(
			await refusal(
				assets().disposalPreview(asset.id, sale(asset, '2026-10-10', 40_000, { hsn: '8471' }), owner),
			),
		).toBe('asset_sale_hsn_digits');
		expect(
			await refusal(
				assets().disposalPreview(
					asset.id,
					{
						...sale(asset, '2026-10-10', 40_000, { invoiceNumber: 'AS/1' }),
						extraGst: { cgstINR: 0, sgstINR: 0, igstINR: 500 },
					},
					owner,
				),
			),
		).toBe('asset_extra_tax_head');
		expect(await told('TI/26-27/000900')).toBe('asset_number_own_series');
		await assets().dispose(asset.id, sale(asset, '2026-10-10', 40_000, { invoiceNumber: 'AS/1' }), owner);
		const other = await buy('Second computer');
		sold.business = other.id;
		expect(
			await refusal(
				assets().dispose(other.id, sale(other, '2026-10-11', 40_000, { invoiceNumber: 'as/1' }), owner),
			),
		).toBe('asset_number_repeated');
		await assets().dispose(
			other.id,
			sale(other, '2026-10-11', 40_000, { invoiceNumber: 'AS/2', stateCode: '27', buyerGstin: MUMBAI_BUYER }),
			owner,
		);
	});

	it('gives October’s return the tax the books carry, with a sale undone in November gone from both', async () => {
		const large = await buy('Large machine');
		sold.large = large.id;
		await assets().dispose(
			large.id,
			sale(large, '2026-10-12', 1_00_000, { invoiceNumber: 'AS/3', stateCode: '27' }),
			owner,
		);
		const wrong = await buy('Wrong one');
		sold.wrong = wrong.id;
		await assets().dispose(wrong.id, sale(wrong, '2026-10-13', 10_000, { invoiceNumber: 'AS/4' }), owner);
		expect(await output('2026-10-31')).toEqual([rs(25_200), rs(4_500), rs(4_500)]);

		at('2026-11-05');
		const back = await assets().undoDisposal(
			wrong.id,
			{ reason: 'The buyer never came', version: (await again(wrong.id)).version },
			owner,
		);
		// Turned round on the sale's own day in the books, so October loses it.
		expect(back).toMatchObject({ status: 'active', disposal: null });
		expect(back.salesTakenBack).toMatchObject([{ soldOn: '2026-10-13', takenBackOn: '2026-10-13', note: null }]);
		expect(await output('2026-10-31')).toEqual([rs(25_200), rs(3_600), rs(3_600)]);

		const gstr1 = await prepare('GSTR-1', '2026-10');
		expect(gstr1.problems).toEqual([]);
		const portal = gstr1.portal as Record<string, { inv: { inum: string }[] }[]>;
		expect(portal['b2b']?.flatMap((row) => row.inv.map((inv) => inv.inum))).toEqual(['AS/2']);
		expect(portal['b2cl']?.flatMap((row) => row.inv.map((inv) => inv.inum))).toEqual(['AS/3']);
		expect(gstr1.portal['doc_issue']).toEqual({
			doc_det: [
				{
					doc_num: 1,
					docs: ['AS/1', 'AS/2', 'AS/3', 'AS/4'].map((number, index) => ({
						num: index + 1,
						from: number,
						to: number,
						totnum: 1,
						cancel: number === 'AS/4' ? 1 : 0,
						net_issue: number === 'AS/4' ? 0 : 1,
					})),
				},
			],
		});
		expect(await refusal(file('GSTR-1', '2026-10', '2026-11-05'))).toBe('gst_return_not_approved');
		expect((await approve(gstr1)).status).toBe('approved');
		await file('GSTR-1', '2026-10', '2026-11-05');
		expect(await outward('2026-10')).toEqual(await output('2026-10-31'));
	});

	it('takes a sale back with one credit note once its month is filed, in the note’s own month', async () => {
		const before = await prepare('GSTR-1', '2026-11');
		// The note is given an hour after the draft, so the draft can say what changed since.
		vi.setSystemTime(new Date('2026-11-05T07:00:00.000Z'));
		const october = await output('2026-10-31');
		const asset = await again(sold.home);
		expect(
			await refusal(assets().undoDisposal(asset.id, { reason: 'Came back', version: asset.version }, owner)),
		).toBe('asset_sale_needs_note');
		const note = (over: Record<string, unknown> = {}) => ({
			number: 'ACN/1',
			on: '2026-11-05',
			reason: 'The buyer sent it back',
			version: asset.version,
			bookOn: null,
			...over,
		});
		expect(await refusal(assets().creditNote(asset.id, note({ on: '2026-10-09' }), owner))).toBe(
			'asset_note_before_sale',
		);
		expect(await refusal(assets().creditNote(asset.id, note({ number: 'CN/26-27/000900' }), owner))).toBe(
			'asset_number_own_series',
		);
		const runs = await raceAtOnce(2, () => assets().creditNote(asset.id, note(), owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const back = await again(asset.id);
		expect(back).toMatchObject({ status: 'active', disposal: null, disposalINR: null, accumulatedPaise: 0 });
		expect(back.salesTakenBack).toMatchObject([
			{ takenBackOn: '2026-11-05', note: { number: 'ACN/1', date: '2026-11-05' } },
		]);

		// October stands as filed; November gives back the tax the invoice charged, once.
		expect(await output('2026-10-31')).toEqual(october);
		expect(await output('2026-11-30')).toEqual([rs(25_200), 0, 0]);
		const { documents } = await returns().changes(before.id);
		expect(documents.map((row) => row.number)).toContain('ACN/1');
		const gstr1 = await prepare('GSTR-1', '2026-11');
		expect(gstr1.problems).toEqual([]);
		expect(gstr1.portal['b2cs']).toMatchObject([{ sply_ty: 'INTRA', pos: '19', txval: -40_000, camt: -3_600 }]);
		// The register and the ledgers still agree.
		const tie = await assets().ledgerTie('2026-11-05', owner);
		expect(tie.ledgers.filter((row) => row.differencePaise !== 0)).toEqual([]);
	});
});
