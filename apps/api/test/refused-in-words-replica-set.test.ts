import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	GstReturnDraftModel,
	JournalVoucherModel,
	MongoBankRepository,
	MongoGstReturnDraftRepository,
	MongoTransferRepository,
} from '@saha-textile/adapters-db-mongo';
import type { BankAccount, StockTransfer } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { TransfersService } from '../src/transfers/transfers.service';
import { canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, sendStock } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';
import { type Answer, ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey } from './accuracy/saves-once';

/**
 * What a store of the database refuses reaches the person as a refusal with its code, never as "Something went wrong":
 * a bank account that is in the books already, and a page somebody else has saved since it was opened. Two copies of the
 * whole API on one database, asked as a browser asks them.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/refused-in-words-replica-set.test.ts
 */
const DATABASE = 'saha_textile_refused_in_words_test';
const BANKS = '/admin/accounts/banks';
const TRANSFERS = '/admin/transfers';

describe.skipIf(!canRun())('what a store refuses is a refusal with its code', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let warehouse = '';
	let shop = '';
	let registrationId = '';
	let made = 0;

	/** An answer as its status and the code of its refusal. */
	const said = ({ status, refusal }: Answer) => [Math.floor(status / 100), refusal?.code ?? null];
	const wentIn = [2, null];
	const refused = (code: string) => [4, code];
	const send = (copy: number, url: string, body: unknown, method: 'POST' | 'PUT' = 'POST') =>
		ask(copies[copy as 0 | 1], person, { method, url, body, headers: formKey() });
	/** Two people press at the same moment, each on a copy and with a form of their own; what each was told, sorted. */
	const both = async (press: (copy: number) => Promise<Answer>) => {
		const answers = await raceAtOnce(2, press);
		return answers.map((run) => (run.ok ? said(run.value) : [0, String(run.error)])).sort();
	};

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		const [here] = copies;
		({ storeId: warehouse, registrationId } = await oneStore(here, '2026-04-01'));
		shop = await addPlace(here, 'Gariahat shop', 'GRH');
		await addCatalogue();
		const { id: supplierId } = await supplierOf(here, 'Phulia Weavers', { kind: 'unregistered' });
		await buy(here, {
			supplierId,
			locationId: warehouse,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 60, unitPriceINR: 100 }],
		});
		person = await signIn(here, OWNER_ID);
	}, 240_000);
	afterAll(async () => {
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	describe('a bank account', () => {
		const accounts = new MongoBankRepository();
		/** The form of an account nobody has added yet, with an opening balance. */
		const form = (more: object = {}) => {
			made += 1;
			return {
				kind: 'current',
				ifsc: 'HDFC0000002',
				bankName: 'HDFC Bank',
				branch: 'Hatibagan',
				holder: 'Saha Textile',
				number: String(60_200_000_000_000 + made),
				shortName: `HDFC ${made}`,
				locationId: warehouse,
				openingINR: 1_000,
				openingOn: '2026-11-01',
				...more,
			};
		};
		const added = async (): Promise<BankAccount> => {
			const answer = await send(0, BANKS, form());
			expect(said(answer)).toEqual(wentIn);
			return answer.body as BankAccount;
		};
		/** The account's form as it was opened, with something typed in it. */
		const typed = ({ version, ...account }: BankAccount, more: object) => ({ ...account, ...more, version });

		it('with the IFSC and number of one in the books is not added', async () => {
			const { number } = await added();
			const had = [(await accounts.list()).length, await JournalVoucherModel.countDocuments({})];
			expect(said(await send(1, BANKS, form({ number })))).toEqual(refused('bank_account_exists'));
			expect([(await accounts.list()).length, await JournalVoucherModel.countDocuments({})]).toEqual(had);
		});

		it('is added once when two people add it at the same moment', async () => {
			for (let round = 0; round < 5; round += 1) {
				const first = form();
				const forms = [first, form({ number: first.number })];
				expect(await both((copy) => send(copy, BANKS, forms[copy]))).toEqual([
					wentIn,
					refused('bank_account_exists'),
				]);
				expect((await accounts.list()).filter(({ number }) => number === first.number)).toHaveLength(1);
			}
		});

		it('is not changed to the IFSC and number of another one', async () => {
			const [one, other] = [await added(), await added()];
			const change = typed(other, { number: one.number, shortName: 'HDFC taken' });
			expect(said(await send(0, `${BANKS}/${other.id}`, change, 'PUT'))).toEqual(refused('bank_account_exists'));
			expect(await accounts.get(other.id)).toEqual(other);
		});

		it('keeps what the first one saved, when two people have its form open', async () => {
			const account = await added();
			const save = (copy: number, holder: string) =>
				send(copy, `${BANKS}/${account.id}`, typed(account, { holder }), 'PUT');
			expect(said(await save(0, 'Asha Das'))).toEqual(wentIn);
			expect(said(await save(1, 'Bina Roy'))).toEqual(refused('bank_account_changed'));
			expect((await accounts.get(account.id))?.holder).toBe('Asha Das');
			const again = (await accounts.get(account.id)) as BankAccount;
			const names = ['Chitra Sen', 'Dipa Pal'];
			const told = await both((copy) =>
				send(copy, `${BANKS}/${account.id}`, typed(again, { holder: names[copy] }), 'PUT'),
			);
			expect(told).toEqual([wentIn, refused('bank_account_changed')]);
		});
	});

	describe('a transfer somebody else has saved since its page was opened', () => {
		const transfers = new MongoTransferRepository();
		const lines = [{ variantId: CATALOGUE.tant.variantId, quantity: 1 }];
		const now = async (id: string) => (await transfers.get(id)) as StockTransfer;
		/** What was packed, as the page sends it: kept for later, or sent off with `dispatch`. */
		const packed = ({ lines: asked, version }: StockTransfer, more: object = {}) => ({
			lines: asked.map(({ lineId, quantity }) => ({ lineId, packed: quantity })),
			sealNumber: 'SEAL-1',
			boxes: 1,
			vehicle: 'WB 26 C 4411',
			version,
			...more,
		});
		const press = (copy: number, { id }: StockTransfer, step: string, body: object) =>
			send(copy, `${TRANSFERS}/${id}/${step}`, body);
		const asked = async () => {
			const answer = await send(0, `${TRANSFERS}/send`, { fromLocationId: warehouse, toLocationId: shop, lines });
			expect(said(answer)).toEqual(wentIn);
			return answer.body as StockTransfer;
		};

		it('is not packed, sent off or cancelled from the older page', async () => {
			const older = await asked();
			expect(said(await press(0, older, 'pack', packed(older, { boxes: 2 })))).toEqual(wentIn);
			const kept = await now(older.id);
			for (const [step, body] of [
				['pack', packed(older, { boxes: 3 })],
				['pack', packed(older, { dispatch: true })],
				['cancel', { reason: 'Not needed', version: older.version }],
			] as const)
				expect([step, ...said(await press(1, older, step, body))]).toEqual([
					step,
					...refused('transfer_changed'),
				]);
			expect(await now(older.id)).toEqual(kept);
			expect(kept.boxes).toBe(2);
		});

		it('is not received, turned round or given a bill from the older page', async () => {
			const older = await sendStock(copies[0], { from: warehouse, to: shop, lines });
			const at = Date.now();
			const bill = (version: number, ewayBillNumber: string) => ({
				ewayBillNumber,
				ewayBillMadeAt: new Date(at - 60_000).toISOString(),
				ewayBillValidUntil: new Date(at + 86_400_000).toISOString(),
				vehicle: 'WB 26 C 4411',
				version,
			});
			expect(said(await press(0, older, 'e-way-bill', bill(older.version, '191234567890')))).toEqual(wentIn);
			// Its bill is cancelled at the portal: the transfer on its way has none again, two saves after the page.
			await service(copies[0], TransfersService).eWayBillChanged({
				transferId: older.id,
				action: 'cancel',
				ewbNumber: '191234567890',
				orderId: null,
				validUntil: null,
				vehicleOrDocumentNo: null,
				place: null,
				remainingKm: null,
				reason: 'Made for the wrong vehicle',
				remark: '',
				byHand: true,
				at: new Date(at).toISOString(),
				by: OWNER_ID,
			});
			const kept = await now(older.id);
			expect(kept.ewayBillNumber).toBeNull();
			const counted = older.lines.map(({ lineId, quantity }) => ({ lineId, arrived: quantity, damaged: 0 }));
			for (const [step, body] of [
				['e-way-bill', bill(older.version, '191234567891')],
				['receive', { lines: counted, version: older.version }],
				['undo', { how: 'never_left', reason: 'Sent off by mistake', version: older.version }],
			] as const)
				expect([step, ...said(await press(1, older, step, body))]).toEqual([
					step,
					...refused('transfer_changed'),
				]);
			expect(await now(older.id)).toEqual(kept);
		});

		it('is packed once when two people save it at the same moment', async () => {
			for (let round = 0; round < 3; round += 1) {
				const older = await asked();
				const told = await both((copy) => press(copy, older, 'pack', packed(older, { boxes: 2 + copy })));
				expect(told).toEqual([wentIn, refused('transfer_changed')]);
				expect((await now(older.id)).version).toBe(older.version + 1);
			}
		});
	});

	it('a return two people prepare at the same moment is prepared once', async () => {
		// Both have read that there is none yet before either saves.
		const save = MongoGstReturnDraftRepository.prototype.save;
		let open = () => {};
		const bothHere = new Promise<void>((resolve) => (open = resolve));
		let here = 0;
		const held = vi.spyOn(MongoGstReturnDraftRepository.prototype, 'save').mockImplementation(async function (
			this: MongoGstReturnDraftRepository,
			...given
		) {
			here += 1;
			if (here === 2) open();
			await bothHere;
			return save.apply(this, given);
		});
		const body = { gstRegistrationId: registrationId, returnType: 'GSTR-1', month: '2026-11' };
		const told = await both((copy) => send(copy, '/admin/accounts/gst/returns', body));
		held.mockRestore();
		expect(told).toEqual([wentIn, refused('gst_draft_changed')]);
		expect(await GstReturnDraftModel.countDocuments({ month: '2026-11', returnType: 'GSTR-1' })).toBe(1);
	});
});
