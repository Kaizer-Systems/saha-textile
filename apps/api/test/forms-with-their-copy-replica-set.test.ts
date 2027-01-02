import { randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel } from '@saha-textile/adapters-db-mongo';
import {
	type BankLayout,
	BankLayoutWrite,
	type CommissionException,
	CommissionExceptionWrite,
	EDocKeysWrite,
	type GstRegistration,
	GstRegistrationWrite,
	JournalVoucherWrite,
	type Ledger,
	type Location,
	LocationUpdate,
	type MatchRule,
	MatchRuleSave,
	type PurchaseOrder,
	PurchaseOrderUpdate,
	PurchaseOrderWrite,
	type PurchaseReturn,
	PurchaseReturnUpdate,
	PurchaseReturnWrite,
	type ShippingException,
	ShippingExceptionWrite,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { ReconcileService } from '../src/banks/reconcile.service';
import { StatementsService } from '../src/banks/statements.service';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { CompanyService } from '../src/company/company.service';
import { EDocsService } from '../src/edocs/edocs.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { PurchaseReturnsService } from '../src/purchasing/purchase-returns.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { eachKeepsTheFirstSave, type Form, form } from './accuracy/one-form';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * Two people have one form open: a GST registration, a path's keys, a bank matching rule, a statement layout, an exception
 * of commission or of delivery, a ledger, a location, a purchase order and a purchase return. A save goes through only over
 * the copy its form was filled from, on the whole API and the replica set. A location's bank accounts are ticks of their
 * own, so both people's stand; a bank line linked elsewhere loses its suggestion in the same step.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/forms-with-their-copy-replica-set.test.ts
 */
const DATABASE = 'saha_textile_forms_with_their_copy_test';

describe.skipIf(!canRun())('a form two people have open', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let registrationId = '';
	const made = { ledger: '', rule: '', layout: '', commission: '', delivery: '', order: '', return: '' };

	const company = () => service(app, CompanyService);
	const edocs = () => service(app, EDocsService);
	const rules = () => service(app, ReconcileService);
	const statements = () => service(app, StatementsService);
	const banks = () => service(app, BanksService);
	const commission = () => service(app, CommissionRulesService);
	const delivery = () => service(app, ShippingAdminService);
	const ledger = () => service(app, LedgerService);
	const ledgers = async () => (await ledger().chart()).ledgers;
	const locations = () => service(app, LocationsService);
	const orders = () => service(app, PurchaseOrdersService);
	const returns = () => service(app, PurchaseReturnsService);
	const found = async <T extends { id: string }>(rows: Promise<readonly T[]>, id: string): Promise<T> => {
		const row = (await rows).find((one) => one.id === id);
		if (!row) throw new Error(`${id} is not there`);
		return row;
	};

	const KEYS = {
		path: 'irpDirect',
		provider: 'irisIrp',
		environment: 'sandbox',
		userName: 'portal-user-name',
		password: 'portal-pass-1',
		clientId: 'portal-client-id-1234',
		clientSecret: 'portal-client-secret',
		publicKeyPem: 'portal-public-key',
	};
	const keysNow = async () => (await edocs().view()).settings?.keys[0];
	const saveKeys = (savedAt: string | null, n: number) =>
		edocs().saveKeys(
			EDocKeysWrite.parse({ ...KEYS, baseUrl: `https://portal-${n}.test`, expectedUpdatedAt: savedAt }),
			OWNER_ID,
		);

	beforeAll(async () => {
		// A server that can keep the portals' keys, with a key of this run only.
		vi.stubEnv('EDOC_KEYS_KEY', randomBytes(32).toString('base64'));
		app = await bootOn(DATABASE);
		({ storeId, registrationId } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		const supplierId = (await supplierOf(app, 'Phulia Weavers')).id;

		const { groups } = await ledger().chart();
		const groupId = groups.find(({ name }) => name === 'Indirect expenses')?.id ?? groups[0]?.id ?? '';
		const typed = { name: 'Shop tea', groupId, active: true, expectedUpdatedAt: null };
		made.ledger = (await ledger().addLedger(typed, OWNER_ID)).id;
		made.rule = (
			await rules().saveRule(
				MatchRuleSave.parse({ when: 'words', words: ['LOCKER'], then: 'leave', expectedUpdatedAt: null }),
				owner,
			)
		).id;
		const columns = { date: 0, description: 1, reference: 2, withdrawal: 4, deposit: 5, balance: 6 };
		made.layout = (
			await statements().saveLayout(
				BankLayoutWrite.parse({
					name: 'HDFC current',
					skipRows: 1,
					dateFormat: 'DD/MM/YY',
					money: 'split',
					columns: { ...columns, amount: null, drcr: null },
					expectedUpdatedAt: null,
				}),
				owner,
			)
		).id;
		made.commission = (
			await commission().saveException(
				null,
				CommissionExceptionWrite.parse({
					target: { kind: 'designation', designation: 'Helper' },
					choice: { kind: 'none' },
				}),
				OWNER_ID,
			)
		).id;
		made.delivery = (
			await delivery().saveException(
				null,
				ShippingExceptionWrite.parse({
					target: { kind: 'product', productId: CATALOGUE.tant.productId },
					domestic: { kind: 'free' },
					international: { kind: 'siteWide' },
				}),
				OWNER_ID,
			)
		).id;
		const { variantId } = CATALOGUE.tant;
		const line = { variantId, quantity: 2, agreedPriceINR: 1_000, gstRatePct: null };
		made.order = (
			await orders().create(
				PurchaseOrderWrite.parse({
					supplierId,
					expectedBy: istDay(new Date()),
					deliverToLocationId: storeId,
					lines: [line],
				}),
				OWNER_ID,
			)
		).id;
		const { entry } = await buy(app, {
			supplierId,
			locationId: storeId,
			number: 'PW-1',
			date: '2026-12-10',
			lines: [{ variantId, quantity: 4, unitPriceINR: 1_000, gstRatePct: 0 }],
		});
		made.return = (
			await returns().create(
				PurchaseReturnWrite.parse({
					purchaseEntryId: entry.id,
					locationId: storeId,
					reason: 'damaged_on_arrival',
					lines: [{ entryLineId: entry.lines[0]?.lineId, quantity: 1 }],
				}),
				OWNER_ID,
				owner,
			)
		).id;
	}, 240_000);
	afterAll(async () => {
		vi.unstubAllEnvs();
		await shutDown(app);
	});

	const FORMS: Record<string, Form<unknown>> = {
		'a GST registration': form<GstRegistration>({
			open: () => found(company().registrations(), registrationId),
			save: ({ gstin, legalName, terms, updatedAt }, n) =>
				company().saveRegistration(
					registrationId,
					GstRegistrationWrite.parse({ gstin, legalName, tradeName: `Shop ${n}`, terms: terms[0] }),
					true,
					() => '',
					OWNER_ID,
					updatedAt,
				),
			now: async () => (await found(company().registrations(), registrationId)).tradeName,
			value: (n) => `Shop ${n}`,
			older: 'stale_revision',
			atOnce: 'gst_registration_changed',
			line: 'company.registration.save',
		}),
		'the keys of an e-invoice path': form<string | null>({
			open: async () => (await keysNow())?.savedAt ?? null,
			save: saveKeys,
			now: async () => (await keysNow())?.baseUrl,
			value: (n) => `https://portal-${n}.test`,
			older: 'stale_revision',
			line: 'settings.edocs.keys_save',
		}),
		'a bank matching rule': form<MatchRule>({
			open: () => found(rules().rules(), made.rule),
			save: (rule, n) =>
				rules().saveRule(
					MatchRuleSave.parse({ ...rule, words: [`LOCKER ${n}`], expectedUpdatedAt: rule.updatedAt }),
					owner,
				),
			now: async () => (await found(rules().rules(), made.rule)).words,
			value: (n) => [`LOCKER ${n}`],
			older: 'stale_revision',
			line: 'bank.rule.save',
		}),
		'a statement layout': form<BankLayout>({
			open: () => statements().layout(made.layout),
			save: ({ updatedAt, ...layout }, n) =>
				statements().saveLayout(
					BankLayoutWrite.parse({ ...layout, skipRows: n, expectedUpdatedAt: updatedAt }),
					owner,
				),
			now: async () => (await statements().layout(made.layout)).skipRows,
			value: (n) => n,
			older: 'stale_revision',
			line: 'bank.layout.save',
		}),
		'a commission exception': form<CommissionException>({
			open: () => commission().exception(made.commission),
			save: ({ updatedAt, ...exception }, n) =>
				commission().saveException(
					made.commission,
					CommissionExceptionWrite.parse({ ...exception, note: `Puja ${n}` }),
					OWNER_ID,
					updatedAt,
				),
			now: async () => (await commission().exception(made.commission)).note,
			value: (n) => `Puja ${n}`,
			older: 'stale_revision',
			line: 'commission_exception.update',
		}),
		'a delivery exception': form<ShippingException>({
			open: () => delivery().exception(made.delivery),
			save: ({ updatedAt, ...exception }, n) =>
				delivery().saveException(
					made.delivery,
					ShippingExceptionWrite.parse({ ...exception, note: `Puja ${n}` }),
					OWNER_ID,
					updatedAt,
				),
			now: async () => (await delivery().exception(made.delivery)).note,
			value: (n) => `Puja ${n}`,
			older: 'stale_revision',
			line: 'shipping_exception.update',
		}),
		'a ledger': form<Ledger>({
			open: () => found(ledgers(), made.ledger),
			save: ({ groupId, active, updatedAt }, n) =>
				ledger().saveLedger(
					made.ledger,
					{ name: `Shop tea ${n}`, groupId, active, expectedUpdatedAt: updatedAt },
					OWNER_ID,
				),
			now: async () => (await found(ledgers(), made.ledger)).name,
			value: (n) => `Shop tea ${n}`,
			older: 'ledger_changed',
			line: 'accounts.ledger.update',
		}),
		'a location': form<Location>({
			open: () => found(locations().list(owner), storeId),
			save: (place, n) =>
				locations().update(
					storeId,
					LocationUpdate.parse({ ...place, name: `Store ${n}`, expectedUpdatedAt: place.updatedAt }),
					OWNER_ID,
				),
			now: async () => (await found(locations().list(owner), storeId)).name,
			value: (n) => `Store ${n}`,
			older: 'stale_revision',
			line: 'settings.location.update',
		}),
		'a purchase order': form<PurchaseOrder>({
			open: () => orders().get(made.order),
			save: (order, n) =>
				orders().update(
					made.order,
					PurchaseOrderUpdate.parse({ ...order, noteToSupplier: `By van ${n}` }),
					OWNER_ID,
				),
			now: async () => (await orders().get(made.order)).noteToSupplier,
			value: (n) => `By van ${n}`,
			older: 'stale_version',
			line: null,
		}),
		'a purchase return': form<PurchaseReturn>({
			open: () => returns().get(made.return),
			save: (doc, n) =>
				returns().update(
					made.return,
					PurchaseReturnUpdate.parse({ ...doc, noteToSupplier: `Torn ${n}` }),
					OWNER_ID,
					owner,
				),
			now: async () => (await returns().get(made.return)).noteToSupplier,
			value: (n) => `Torn ${n}`,
			older: 'stale_version',
			line: null,
		}),
	};

	eachKeepsTheFirstSave(FORMS);

	it('says no key of a path and no GSTIN, in a refusal or in the edit log', async () => {
		const { gstin } = await found(company().registrations(), registrationId);
		const registration = FORMS['a GST registration'] as Form<unknown>;
		const refused: unknown[] = [];
		const keep = (work: Promise<unknown>) =>
			work.then(
				() => expect.fail('an older form went through'),
				(error: { getResponse: () => unknown; message: string }) =>
					refused.push(error.message, error.getResponse()),
			);
		const [keys, shown] = [await keysNow(), await registration.open()];
		await saveKeys(keys?.savedAt ?? null, 20);
		await registration.save(shown, 20);
		await keep(saveKeys(keys?.savedAt ?? null, 21));
		await keep(registration.save(shown, 21));
		for (const value of [...Object.values(KEYS).slice(3), gstin])
			expect(JSON.stringify(refused)).not.toContain(value);
		const written = JSON.stringify(await AuditLogModel.find({ entityType: 'edoc_keys' }).lean());
		expect(written).toContain('password');
		for (const value of Object.values(KEYS).slice(3)) expect(written).not.toContain(value);
	});

	it('keeps both people’s ticks when they change a location’s bank accounts at the same moment', async () => {
		const place = (await locations().list(owner)).find(({ id }) => id === storeId) as Location;
		const second = await locations().create(
			LocationUpdate.parse({
				...place,
				name: 'Second store',
				shortCode: 'TWO',
				expectedUpdatedAt: place.updatedAt,
			}),
			OWNER_ID,
		);
		const accounts = async () => (await banks().list(owner)).items;
		const [bank] = await accounts();
		if (!bank) throw new Error('the store has a bank account');
		const used = async () => (await found(accounts(), bank.id)).locationIds.toSorted();
		const both = [storeId, second.id].toSorted();
		for (let round = 0; round < 5; round += 1) {
			await banks().linkLocation(second.id, { ticked: [], unticked: [bank.id] }, owner);
			await banks().linkLocation(storeId, { ticked: [], unticked: [bank.id] }, owner);
			expect(await used()).toEqual([]);
			const ticks = await raceAtOnce(2, (index) =>
				banks().linkLocation(both[index] as string, { ticked: [bank.id], unticked: [] }, owner),
			);
			expect(ticks.map(({ ok }) => ok)).toEqual([true, true]);
			expect(await used()).toEqual(both);
		}
		// Ticked twice at the same moment, it is used there once, with one line in the edit log.
		await banks().linkLocation(storeId, { ticked: [], unticked: [bank.id] }, owner);
		const action = 'bank.account.locations';
		const had = await AuditLogModel.countDocuments({ action });
		await raceAtOnce(2, () => banks().linkLocation(storeId, { ticked: [bank.id], unticked: [] }, owner));
		expect([await used(), await AuditLogModel.countDocuments({ action })]).toEqual([both, had + 1]);
		// Taken off again, the account and its line are saved together or not at all.
		const { line } = await oneWithItsLine(action, () =>
			banks().linkLocation(storeId, { ticked: [], unticked: [bank.id] }, owner),
		);
		expect(await used()).toEqual([second.id]);
		expect([line.entityId, line.metadata]).toEqual([bank.id, { name: bank.shortName, locationId: storeId }]);
	});

	it('links a bank line elsewhere and turns its suggestion down in one step, or neither', async () => {
		const [bank] = (await banks().list(owner)).items;
		if (!bank) throw new Error('the store has a bank account');
		const [today, sums] = [istDay(new Date()), [1_500, 2_500] as const];
		const period = { from: today, to: today };
		const capital = (await ledgers()).find(({ name }) => /capital/i.test(name))?.id as string;
		const received = async (rupees: number, narration: string) => {
			const write = JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: today,
				narration,
				lines: [
					{ ledgerId: bank.ledgerId, locationId: storeId, debitPaise: rs(rupees) },
					{ ledgerId: capital, locationId: storeId, creditPaise: rs(rupees) },
				],
			});
			return (await ledger().postByHand(write, owner)).id;
		};
		const suggested = [await received(1_500, 'Boutique Nila'), await received(2_500, 'Boutique Nila')];
		const other = [await received(1_500, 'Cash deposited'), await received(2_500, 'Cash deposited')];
		await statements().save(
			bank.id,
			{
				fileName: 'bank.csv',
				openingPaise: 0,
				closingPaise: rs(4_000),
				lines: sums.map((rupees) => ({
					date: today,
					description: 'NEFT CR BOUTIQUE NILA',
					reference: '',
					outPaise: 0,
					inPaise: rs(rupees),
					balancePaise: null,
				})),
			},
			owner,
		);
		const shown = async () => (await rules().view(bank.id, { ...period, tab: 'suggested' })).items;
		const rows = (await shown()).toSorted((a, b) => a.inPaise - b.inPaise);
		expect(rows.map((row) => row.match?.voucherIds)).toEqual(suggested.map((id) => [id]));
		const elsewhere = (at: 0 | 1) =>
			rules().link(
				bank.id,
				rows[at]?.id as string,
				{ voucherIds: [other[at] as string], topUp: null, instead: period },
				owner,
			);
		const turnedDown = () => AuditLogModel.countDocuments({ action: 'bank.line.reject' });

		// Its last part refused, the line keeps its suggestion and nothing is linked.
		const had = await turnedDown();
		const { done } = await oneWithItsLine('bank.line.accept', () => elsewhere(0));
		expect(done).toMatchObject({
			status: 'accepted',
			match: { voucherIds: [other[0]], why: 'linked' },
			rejectedKeys: [suggested[0]],
		});
		expect([await turnedDown(), (await shown()).map(({ id }) => id)]).toEqual([had + 1, [rows[1]?.id]]);

		// Pressed twice at the same moment: linked once, and its suggestion turned down once.
		const presses = await raceAtOnce(2, () => elsewhere(1));
		expect(presses.filter(({ ok }) => ok)).toHaveLength(1);
		const [refused] = presses.flatMap((one) => (one.ok ? [] : [one.error]));
		expect(await refusal(Promise.reject(refused))).toBe('bank_line_already_matched');
		expect([await turnedDown(), await shown()]).toEqual([had + 2, []]);
		const linked = (await rules().view(bank.id, { ...period, tab: 'accepted' })).items;
		expect(linked.find(({ id }) => id === rows[1]?.id)?.rejectedKeys).toEqual([suggested[1]]);
	});
});
