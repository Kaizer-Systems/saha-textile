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
import { bootOn, canRun, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * Two people have one form open: a GST registration, a path's keys, a bank matching rule, a statement layout, an exception
 * of commission or of delivery, a ledger, a location, a purchase order and a purchase return. A save goes through only over
 * the copy its form was filled from, on the whole API and the replica set. A location's bank accounts are ticks of their
 * own, so both people's stand.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/forms-with-their-copy-replica-set.test.ts
 */
const DATABASE = 'saha_textile_forms_with_their_copy_test';

/** One form: what it opens with, its save with the `n`th value typed, the value as it is stored, and what refuses it. */
interface Form<Opened> {
	open: () => Promise<Opened>;
	save: (opened: Opened, n: number) => Promise<unknown>;
	now: () => Promise<unknown>;
	value: (n: number) => unknown;
	/** What an older form is refused with. */
	older: string;
	/** What the second of two saves of the same moment is refused with, where that isn't the same. */
	atOnce?: string;
	/** Its line in the edit log; null where the save is one record with none. */
	line: string | null;
}
const form = <Opened>(one: Form<Opened>) => one as Form<unknown>;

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
				),
			now: async () => (await statements().layout(made.layout)).skipRows,
			value: (n) => n,
			older: 'stale_revision',
			line: null,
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

	describe.each(Object.entries(FORMS))('%s', (_name, { open, save, now, value, older, atOnce, line }) => {
		const lines = () => (line ? AuditLogModel.countDocuments({ action: line }) : Promise.resolve(0));
		const added = line ? 1 : 0;

		it('keeps what the first one saved, when the second one saves the form opened before', async () => {
			await save(await open(), 1);
			const [first, second] = [await open(), await open()];
			const had = await lines();
			await save(first, 2);
			expect(await refusal(save(second, 3))).toBe(older);
			expect([await now(), await lines()]).toEqual([value(2), had + added]);
			// Opened again, the second one's goes in.
			await save(await open(), 3);
			expect(await now()).toEqual(value(3));
		});

		it('takes one of two saves of the same moment', async () => {
			for (let round = 0; round < 5; round += 1) {
				const opened = await open();
				const typed = [10 + 2 * round, 11 + 2 * round];
				const had = await lines();
				const saves = await raceAtOnce(2, (index) => save(opened, typed[index] as number));
				const won = saves.filter(({ ok }) => ok);
				expect(won).toHaveLength(1);
				const [refused] = saves.flatMap((one) => (one.ok ? [] : [one.error]));
				expect([older, atOnce]).toContain(await refusal(Promise.reject(refused)));
				expect([await now(), await lines()]).toEqual([value(typed[won[0]?.index ?? 0] as number), had + added]);
			}
		});

		it.skipIf(!line)('is saved whole with its line, or not at all', async () => {
			const opened = await open();
			await oneWithItsLine(line as string, () => save(opened, 4));
			expect(await now()).toEqual(value(4));
		});
	});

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
		// Ticked twice at the same moment, it is used there once.
		await raceAtOnce(2, () => banks().linkLocation(storeId, { ticked: [bank.id], unticked: [] }, owner));
		expect(await used()).toEqual(both);
	});
});
