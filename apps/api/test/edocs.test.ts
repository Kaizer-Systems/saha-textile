import { BadRequestException, ConflictException } from '@nestjs/common';
import { EDocument, Order, OrderSettings, TaxInvoice, type EDocCall, type EDocSettings } from '@saha-textile/contracts';
import {
	EDocUnavailableError,
	type EDocKeyStore,
	type EDocListFilter,
	type EDocRepository,
	type EDocSecrets,
	type EDocumentChange,
	EDocRefusedError,
	type EInvoiceGateway,
	type EInvoiceResult,
	type OrderSettingsRepository,
	type ShopDetailsRepository,
	StaleVersionError,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import type { AnyEDocGateway, EDocGatewayFactory } from '../src/edocs/edoc-gateways';
import { EDocsOrderBridge, eInvoicePortFrom } from '../src/edocs/edocs-order-bridge';
import { EDocsService } from '../src/edocs/edocs.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { EINVOICE_LAW, companyWithTurnover } from './einvoice-law-stubs';

const GSTIN = '19DBYPS6736R1ZZ';
const BARASAT = {
	id: 'loc_bar',
	name: 'Barasat warehouse',
	address: '11/1A K.B. Bose Road',
	city: 'Barasat',
	pin: '700124',
	phone: '',
	email: '',
};
const IRN_RESULT: EInvoiceResult = {
	irn: 'a'.repeat(64),
	ackNo: '112410123456789',
	ackDate: '2026-11-23T10:05:00.000Z',
	signedQr: 'eyJhbGciOiJSUzI1NiJ9.e30.sig',
	signedInvoice: null,
	ewb: null,
};
const INVOICE = TaxInvoice.parse({
	id: 'ti_1',
	number: 'TI/26-27/000001',
	date: '2026-11-23',
	gstRegistrationId: 'reg_wb',
	gstin: GSTIN,
	locationId: 'loc_bar',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-482207',
	seller: { name: 'K.R. Marketing', gstin: GSTIN, address: 'Barasat', stateCode: '19' },
	buyer: { name: 'Rang Mahal Boutique LLP', gstin: '27AAKFR1234M1Z2', address: 'Mumbai', stateCode: '27' },
	placeOfSupply: '27',
	interState: true,
	lines: [
		{
			lineId: 'a',
			sku: 'S1',
			title: 'Saree',
			hsn: '5007',
			quantity: 1,
			unitPriceINR: 21_000,
			ratePercent: 5,
			taxableINR: 20_000,
			igstINR: 1_000,
			totalINR: 21_000,
		},
	],
	taxableINR: 20_000,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 1_000,
	roundOffINR: 0,
	totalINR: 21_000,
	createdAt: '2026-11-23T10:00:00.000Z',
});

class MemoryEDocs implements EDocRepository {
	settings: EDocSettings | null = null;
	docs: EDocument[] = [];
	calls: EDocCall[] = [];
	async getSettings() {
		return this.settings;
	}
	async saveSettings(s: EDocSettings) {
		this.settings = s;
		return s;
	}
	async findActive(kind: 'eInvoice' | 'eWayBill', documentId: string) {
		return this.docs.find((d) => d.kind === kind && d.documentId === documentId && d.status === 'active') ?? null;
	}
	async findActiveByOrder(kind: 'eInvoice' | 'eWayBill', orderId: string) {
		return this.docs.find((d) => d.kind === kind && d.orderId === orderId && d.status === 'active') ?? null;
	}
	async eWayBillsEnding(from: string, to: string, limit: number) {
		return this.docs
			.filter((d) => d.kind === 'eWayBill' && d.status === 'active' && !!d.validUntil)
			.filter((d) => (d.validUntil as string) > from && (d.validUntil as string) <= to)
			.slice(0, limit);
	}
	async findById(id: string) {
		return this.docs.find((d) => d.id === id) ?? null;
	}
	async insert(d: EDocument) {
		this.docs.push(d);
	}
	async change(id: string, change: EDocumentChange) {
		this.docs = this.docs.map((x) => (x.id === id ? EDocument.parse({ ...x, ...change }) : x));
		return this.findById(id);
	}
	async list(f: EDocListFilter) {
		const rows = this.docs.filter((d) => d.kind === f.kind);
		return { rows, total: rows.length };
	}
	async logCall(c: EDocCall) {
		this.calls.push(c);
	}
	async listCalls() {
		return { rows: this.calls, total: this.calls.length };
	}
}
class MemoryKeys implements EDocKeyStore {
	constructor(readonly available = true) {}
	stored = new Map<string, EDocSecrets>();
	async put(g: string, p: string, s: EDocSecrets) {
		this.stored.set(`${g}:${p}`, s);
	}
	async get(g: string, p: string) {
		return this.stored.get(`${g}:${p}`) ?? null;
	}
	async remove(g: string, p: string) {
		this.stored.delete(`${g}:${p}`);
	}
}

function setup(
	options: {
		keysAvailable?: boolean;
		testFails?: boolean;
		invoices?: TaxInvoice[];
		generate?: () => Promise<EInvoiceResult>;
		/** The company's 2025-26 PAN turnover (e-invoicing applies above RS-LIMITS' limit). */
		turnoverINR?: number;
	} = {},
) {
	const repo = new MemoryEDocs();
	const keys = new MemoryKeys(options.keysAvailable ?? true);
	let orderSettings = OrderSettings.parse({});
	const orderRepo: OrderSettingsRepository = {
		get: async () => orderSettings,
		read: async () => ({ settings: orderSettings, unreadable: [], reason: '' }),
		save: async (s) => (orderSettings = { ...s, revision: s.revision + 1 }),
	};
	const shop: ShopDetailsRepository = {
		get: async () => ({ gstin: GSTIN }) as never,
		save: async () => undefined,
		nameHome: async () => undefined,
	};
	const gateway: EInvoiceGateway = {
		test: async () => {
			if (options.testFails) throw new EDocUnavailableError('edoc_network');
		},
		generate: async (_gstin, json) => {
			sent.push(json);
			if (!options.generate) throw new Error('not used');
			return options.generate();
		},
		cancel: async () => ({ cancelledAt: '' }),
		byDocument: async () => (options.generate ? { ...IRN_RESULT, ackNo: 'fetched' } : null),
		gstinDetails: async () => {
			throw new Error('not used');
		},
		eWayBillByIrn: async () => {
			throw new Error('not used');
		},
	};
	const factory = { build: (): AnyEDocGateway => ({ kind: 'eInvoice', gateway }) } as unknown as EDocGatewayFactory;
	const service = new EDocsService(
		repo,
		keys,
		shop,
		orderRepo,
		factory,
		EINVOICE_LAW as never,
		companyWithTurnover(options.turnoverINR) as never,
		dateRulesOver(),
	);
	const sent: Record<string, unknown>[] = [];
	const bridge = new EDocsOrderBridge(
		service,
		{ listForOrder: async () => options.invoices ?? [] },
		{
			detailsOf: async () => ({
				whole: true,
				issuer: {
					...BARASAT,
					legalName: 'Ananya Sen',
					tradeName: 'K.R. Marketing',
					addressLines: [BARASAT.address],
				} as never,
			}),
		},
	);
	return { service, repo, keys, bridge, sent, orderSettings: () => orderSettings };
}

const irisKeys = {
	path: 'irpDirect' as const,
	provider: 'irisIrp' as const,
	environment: 'sandbox' as const,
	baseUrl: 'https://sandbox.einvoice6.gst.gov.in',
	userName: 'api-user',
	password: 'pw',
	clientId: 'client-1234',
	clientSecret: 'secret',
	publicKeyPem: '-----BEGIN PUBLIC KEY-----x-----END PUBLIC KEY-----',
	expectedUpdatedAt: null,
};

describe('e-invoice and e-way bill settings (addendum 2)', () => {
	it('starts by hand, with the threshold taken from Order settings', async () => {
		const { service } = setup();
		const view = await service.view();
		expect(view).toMatchObject({
			gstin: GSTIN,
			keysAvailable: true,
			settings: { eInvoicePath: 'manual', eWayBillPath: 'manual', eWayBillThresholdINR: 50_000 },
			eInvoiceLimit: { limitINR: 50_000_000, since: '2017-18' },
		});
	});

	it('names no turnover limit where no rule gives one', async () => {
		const shop = { get: async () => null };
		const bare = new EDocsService(
			{} as never,
			{ available: true } as never,
			shop as never,
			{} as never,
			{} as never,
		);
		expect(await bare.view()).toEqual({ gstin: null, settings: null, eInvoiceLimit: null, keysAvailable: true });
	});

	it('refuses an automatic path until its keys pass Test (AE1), then switches it on', async () => {
		const { service } = setup();
		const write = {
			eInvoicePath: 'irpDirect' as const,
			eWayBillPath: 'manual' as const,
			eWayBillWithEInvoice: true,
			eInvoiceEnabledFrom: '2027-04-01',
			eWayBillThresholdINR: 50_000,
		};
		await expect(service.saveSettings(write, null, 'usr_1')).rejects.toBeInstanceOf(BadRequestException);
		await service.saveKeys(irisKeys, 'usr_1');
		let view = await service.view();
		expect(view.settings?.keys[0]).toMatchObject({
			path: 'irpDirect',
			clientIdHint: '…1234',
			hasClientSecret: true,
			testOk: null,
		});
		expect(JSON.stringify(view)).not.toContain('secret');
		view = await service.test('irpDirect', 'usr_1');
		expect(view.settings?.keys[0]?.testOk).toBe(true);
		view = await service.saveSettings(write, view.settings!.updatedAt, 'usr_1');
		expect(view.settings?.eInvoicePath).toBe('irpDirect');
	});

	it('keeps stored secrets when blanks are sent, and needs the public key for a direct path', async () => {
		const { service, keys } = setup();
		const first = (await service.saveKeys(irisKeys, 'usr_1')).settings?.keys[0]?.savedAt as string;
		await service.saveKeys(
			{ ...irisKeys, password: '', clientSecret: undefined, expectedUpdatedAt: first },
			'usr_1',
		);
		expect(await keys.get(GSTIN, 'irpDirect')).toMatchObject({ password: 'pw', clientSecret: 'secret' });
		// Keys typed on a form opened before they were first saved are refused, and the refusal names none of them.
		const older = await service
			.saveKeys({ ...irisKeys, password: 'older-pass' }, 'usr_1')
			.catch((error: unknown) => error);
		expect(older).toMatchObject({ status: 409, response: { issues: [{ code: 'stale_revision' }] } });
		for (const value of ['older-pass', 'client-1234', 'secret', 'api-user', 'PUBLIC KEY'])
			expect(JSON.stringify((older as ConflictException).getResponse())).not.toContain(value);
		expect(await keys.get(GSTIN, 'irpDirect')).toMatchObject({ password: 'pw' });
		const { service: fresh } = setup();
		await expect(fresh.saveKeys({ ...irisKeys, publicKeyPem: undefined }, 'usr_1')).rejects.toBeInstanceOf(
			BadRequestException,
		);
	});

	it('says automatic paths need the server key when EDOC_KEYS_KEY is missing', async () => {
		const { service } = setup({ keysAvailable: false });
		expect((await service.view()).keysAvailable).toBe(false);
		await expect(service.saveKeys(irisKeys, 'usr_1')).rejects.toThrow('edoc_keys_key_missing');
	});

	it('is a conflict in words when somebody saved since the page was read, whatever was pressed', async () => {
		const { service, repo } = setup();
		const savedAt = (await service.saveKeys(irisKeys, 'usr_1')).settings?.keys[0]?.savedAt as string;
		const newer = new StaleVersionError('edoc_settings', GSTIN, {
			version: 2,
			updatedAt: '2026-12-26T04:30:00.000Z',
			updatedBy: 'usr_2',
		});
		const store = vi.spyOn(repo, 'saveSettings').mockRejectedValue(newer);
		const write = {
			eInvoicePath: 'manual' as const,
			eWayBillPath: 'manual' as const,
			eWayBillWithEInvoice: true,
			eInvoiceEnabledFrom: null,
			eWayBillThresholdINR: 50_000,
		};
		const presses = [
			() => service.saveSettings(write, '2026-12-01T04:30:00.000Z', 'usr_1'),
			() => service.saveKeys({ ...irisKeys, expectedUpdatedAt: savedAt }, 'usr_1'),
			() => service.test('irpDirect', 'usr_1'),
			() => service.removeKeys('irpDirect', 'usr_1'),
		];
		for (const press of presses) {
			const refused = await press().catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(ConflictException);
			expect(refused).toMatchObject({ response: { issues: [{ code: 'edoc_settings_changed' }] } });
		}
		// Any other failure of the store stays itself.
		const down = new Error('the store is down');
		store.mockRejectedValue(down);
		for (const press of presses.slice(0, 2)) await expect(press()).rejects.toBe(down);
	});

	it('names every refusal by its code in the answer, so that the page can say it', async () => {
		const { service } = setup();
		const code = async (press: Promise<unknown>) => {
			const refused = (await press.catch((error: unknown) => error)) as { getResponse: () => unknown };
			return (refused.getResponse() as { issues: { code: string }[] }).issues[0]?.code;
		};
		const automatic = {
			eInvoicePath: 'irpDirect' as const,
			eWayBillPath: 'manual' as const,
			eWayBillWithEInvoice: true,
			eInvoiceEnabledFrom: null,
			eWayBillThresholdINR: 50_000,
		};
		expect(await code(service.saveSettings(automatic, null, 'usr_1'))).toBe(
			'edoc_path_needs_tested_keys:irpDirect',
		);
		expect(await code(service.saveKeys({ ...irisKeys, publicKeyPem: undefined }, 'usr_1'))).toBe(
			'edoc_keys_incomplete',
		);
		expect(await code(service.test('irpDirect', 'usr_1'))).toBe('edoc_keys_needed');
		expect(await code(setup({ keysAvailable: false }).service.saveKeys(irisKeys, 'usr_1'))).toBe(
			'edoc_keys_key_missing',
		);
	});

	it('records a failed Test with its reason and keeps the path by hand', async () => {
		const { service, repo } = setup({ testFails: true });
		await service.saveKeys(irisKeys, 'usr_1');
		const view = await service.test('irpDirect', 'usr_1');
		expect(view.settings?.keys[0]).toMatchObject({ testOk: false, testMessage: 'edoc_network' });
		expect(repo.calls.at(-1)).toMatchObject({ action: 'test', ok: false, code: 'unavailable' });
	});

	it('keeps the day the portal enabled the GSTIN, gone by or ahead, or none, and refuses what is no day', async () => {
		const { service } = setup();
		const write = (eInvoiceEnabledFrom: string | null) => ({
			eInvoicePath: 'manual' as const,
			eWayBillPath: 'manual' as const,
			eWayBillWithEInvoice: true,
			eInvoiceEnabledFrom,
			eWayBillThresholdINR: 50_000,
		});
		const read = async () => (await service.view()).settings;
		for (const day of ['2026-04-01', '2027-04-01', null]) {
			await service.saveSettings(write(day), (await read())?.updatedAt ?? null, 'usr_1');
			expect((await read())?.eInvoiceEnabledFrom).toBe(day);
		}
		const answer = await refusedDay(service.saveSettings(write('2026-02-30'), null, 'usr_1'));
		expect(answer).toMatchObject({
			code: 'date_not_a_day',
			field: 'edocs.eInvoiceEnabledFrom',
			sent: '2026-02-30',
		});
		expect((await read())?.eInvoiceEnabledFrom).toBeNull();
	});

	it('shows Rule 138’s limit from RS-GST, and a threshold typed on the page decides nothing (owner lock)', async () => {
		const { service, orderSettings } = setup();
		const before = orderSettings().eWayBillThresholdINR;
		const saved = await service.saveSettings(
			{
				eInvoicePath: 'manual',
				eWayBillPath: 'manual',
				eWayBillWithEInvoice: true,
				eInvoiceEnabledFrom: null,
				eWayBillThresholdINR: 100_000,
			},
			null,
			'usr_1',
		);
		// The page shows the law's ₹50,000 (RS-GST, from 1 April 2018); Order settings are left as they were.
		expect(saved.settings?.eWayBillThresholdINR).toBe(50_000);
		expect(orderSettings().eWayBillThresholdINR).toBe(before);
		// Within a State with no limit of its own, the general one; no rule data: none.
		expect(await service.eWayBillLimit('2026-11-23', '19', '19')).toBe(50_000);
		const unread = new EDocsService({} as never, {} as never, {} as never, {} as never, {} as never);
		expect(await unread.eWayBillLimit('2026-11-23', null, null)).toBeNull();
	});

	it('the order page’s Raise opens the by-hand popup on the by-hand path, and on an automatic path until the order has its tax invoice', async () => {
		const { service, bridge, repo } = setup();
		const order = { id: 'ord_1', orderNumber: 'ST-2611-482207', createdAt: '2026-11-22T10:00:00.000Z' } as never;
		expect(await bridge.raise(order, 'eInvoice')).toEqual({ kind: 'notConnected' });
		await service.saveKeys(irisKeys, 'usr_1');
		const tested = await service.test('irpDirect', 'usr_1');
		await service.saveSettings(
			{
				eInvoicePath: 'irpDirect',
				eWayBillPath: 'manual',
				eWayBillWithEInvoice: true,
				eInvoiceEnabledFrom: '2026-04-01',
				eWayBillThresholdINR: 50_000,
			},
			tested.settings!.updatedAt,
			'usr_1',
		);
		await bridge.refresh();
		expect(bridge.connected('eInvoice')).toBe(true);
		expect(await bridge.raise(order, 'eInvoice')).toEqual({ kind: 'notConnected', why: 'invoice_not_issued' });
		expect(repo.calls.at(-1)).toMatchObject({ action: 'generate', ok: false, code: 'invoice_not_issued' });
	});

	it('keeps one active record per order and document kind when entered by hand again', async () => {
		const { service, repo } = setup();
		const order = {
			id: 'ord_1',
			orderNumber: 'ST-2611-482207',
			createdAt: '2026-11-22T10:00:00.000Z',
			eWayBill: {
				number: '34101234567890',
				generatedOn: '2026-11-22T11:03:00.000Z',
				validUntil: '2026-12-02T18:29:59.000Z',
			},
		} as never;
		await service.recordForOrder(order, 'eWayBill', 'manual', 'usr_1');
		await service.recordForOrder(order, 'eWayBill', 'manual', 'usr_1');
		expect(repo.docs.filter((d) => d.status === 'active')).toHaveLength(1);
		expect(repo.docs.find((d) => d.status === 'active')).toMatchObject({
			ewbNumber: '34101234567890',
			documentNumber: 'ST-2611-482207',
			path: 'manual',
		});
		expect(repo.calls.at(-1)).toMatchObject({ action: 'manualEntry', ok: true });
	});
	it('needs an IRN only where the law asks for e-invoices, from the portal’s date when recorded (owner lock)', async () => {
		// K.R. Marketing's ₹3 crore is below RS-LIMITS' ₹5 crore: no e-invoices, whatever is recorded.
		expect(await setup({ turnoverINR: 30_000_000 }).service.eInvoiceEnabled('2026-11-23')).toBe(false);
		// Above it, the law alone decides while no portal date is recorded.
		const { service } = setup();
		expect(await service.eInvoiceEnabled('2026-11-23')).toBe(true);
		expect(await service.eInvoiceDuty('2026-11-23')).toEqual({
			applies: true,
			reportWithinDays: null,
			turnoverConfirmed: true,
			limitINR: 50_000_000,
			since: '2017-18',
			missingYears: [],
		});
		// No rule data or company to read, or no profile saved yet: the law can't be read as applying.
		const unread = new EDocsService({} as never, {} as never, {} as never, {} as never, {} as never);
		expect(await unread.eInvoiceDuty('2026-11-23')).toEqual({
			applies: false,
			reportWithinDays: null,
			turnoverConfirmed: false,
			limitINR: null,
			since: null,
			missingYears: [],
		});
		const noProfile = new EDocsService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			EINVOICE_LAW as never,
			{
				getProfile: async () => null,
			} as never,
		);
		expect((await noProfile.eInvoiceDuty('2026-11-23')).applies).toBe(false);
		await service.saveSettings(
			{
				eInvoicePath: 'manual',
				eWayBillPath: 'manual',
				eWayBillWithEInvoice: true,
				eInvoiceEnabledFrom: '2027-04-01',
				eWayBillThresholdINR: 50_000,
			},
			null,
			'usr_1',
		);
		expect(await service.eInvoiceEnabled('2026-11-23')).toBe(false);
		expect(await service.eInvoiceEnabled('2027-04-01')).toBe(true);
	});

	async function connectIris(service: EDocsService) {
		await service.saveKeys(irisKeys, 'usr_1');
		const tested = await service.test('irpDirect', 'usr_1');
		await service.saveSettings(
			{
				eInvoicePath: 'irpDirect',
				eWayBillPath: 'manual',
				eWayBillWithEInvoice: true,
				eInvoiceEnabledFrom: '2026-04-01',
				eWayBillThresholdINR: 50_000,
			},
			tested.settings!.updatedAt,
			'usr_1',
		);
	}
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-482207',
		createdAt: '2026-11-22T10:00:00.000Z',
		addresses: {
			delivery: {
				fullName: 'Rang Mahal',
				line1: 'Linking Road',
				city: 'Mumbai',
				postalCode: '400050',
				gstStateCode: '27',
			},
		},
	} as never;

	it('registers the order’s tax invoice when connected: the same number and lines (D1, EI4A)', async () => {
		const { service, bridge, sent } = setup({ invoices: [INVOICE], generate: async () => IRN_RESULT });
		await connectIris(service);
		const outcome = await bridge.raise(order, 'eInvoice');
		expect(outcome).toEqual({
			kind: 'raised',
			record: {
				irn: IRN_RESULT.irn,
				ackNo: IRN_RESULT.ackNo,
				ackDate: IRN_RESULT.ackDate,
				signedQr: IRN_RESULT.signedQr,
				source: 'api',
			},
			invoice: INVOICE,
		});
		expect(sent[0]).toMatchObject({ DocDtls: { No: 'TI/26-27/000001', Dt: '23/11/2026' } });
		// The e-way bill's path is by hand here: no connection, so no reason beside it.
		expect(await bridge.raise(order, 'eWayBill')).toEqual({ kind: 'notConnected' });
	});

	it('fetches the IRN of an invoice the IRP already has, and shows a refusal as it is (AE7)', async () => {
		const duplicate = setup({
			invoices: [INVOICE],
			generate: async () => {
				throw new EDocRefusedError('2150', 'Duplicate IRN');
			},
		});
		await connectIris(duplicate.service);
		expect(await duplicate.bridge.raise(order, 'eInvoice')).toMatchObject({
			kind: 'raised',
			record: { ackNo: 'fetched' },
		});
		const refused = setup({
			invoices: [INVOICE],
			generate: async () => {
				throw new EDocRefusedError('2265', 'Recipient GSTIN is not valid');
			},
		});
		await connectIris(refused.service);
		expect(await refused.bridge.raise(order, 'eInvoice')).toEqual({
			kind: 'refused',
			message: '2265: Recipient GSTIN is not valid',
		});
	});

	it('records the e-document against the tax invoice once there is one', async () => {
		const { service, repo } = setup();
		const withEwb = {
			...(order as object),
			eWayBill: {
				number: '34101234567890',
				generatedOn: '2026-11-23T11:03:00.000Z',
				validUntil: '2026-12-02T18:29:59.000Z',
			},
		} as never;
		await service.recordForOrder(withEwb, 'eWayBill', 'manual', 'usr_1');
		await service.recordForOrder(withEwb, 'eWayBill', 'manual', 'usr_1', INVOICE);
		const active = repo.docs.filter((d) => d.status === 'active');
		expect(active).toHaveLength(1);
		expect(active[0]).toMatchObject({ documentId: 'ti_1', documentNumber: 'TI/26-27/000001', valueINR: 21_000 });
	});

	it('records an IRN against the invoice it was made for, when another person’s is recorded at that moment', async () => {
		const second = { ...INVOICE, id: 'ti_2', number: 'TI/26-27/000002' };
		const invoices = [INVOICE, second];
		const { service, repo, bridge, sent } = setup({ invoices, generate: async () => IRN_RESULT });
		await connectIris(service);
		const line = { lineId: 'a', productId: 'p1', title: { en: 'Saree' }, sku: 'S1', quantity: 2 };
		const mumbai = {
			...{ fullName: 'Rang Mahal', line1: 'Linking Road', city: 'Mumbai', state: 'Maharashtra' },
			...{ postalCode: '400050', country: 'IN', gstStateCode: '27' },
		};
		const paid = { unitPriceINR: 21_000, unitPricePaid: 21_000, lineTotalINR: 42_000, lineTotalPaid: 42_000 };
		const stored = Order.parse({
			...(order as object),
			currency: 'INR',
			lines: [{ ...line, ...paid }],
			subtotalINR: 42_000,
			subtotalPaid: 42_000,
			totalINR: 42_000,
			totalPaid: 42_000,
			status: 'packed',
			paymentStatus: 'paid',
			addresses: { billing: mumbai, delivery: mumbai },
		});
		const theirs = { ...IRN_RESULT, irn: 'b'.repeat(64), source: 'manual', by: 'adm_2', at: IRN_RESULT.ackDate };
		const without = service.invoicesWithoutIrn.bind(service);
		vi.spyOn(service, 'invoicesWithoutIrn').mockImplementationOnce(async (issued) => {
			const waiting = await without(issued);
			await service.recordForOrder(
				{ ...stored, eInvoice: theirs } as Order,
				'eInvoice',
				'manual',
				'adm_2',
				INVOICE,
			);
			return waiting;
		});
		const none = undefined as never;
		const orders = new AdminOrdersService(
			{ findById: async () => stored, update: async (next: Order) => next } as never,
			...([none, none, none, none, none, none] as const),
			eInvoicePortFrom({ connected: () => true, raise: bridge.raise.bind(bridge) } as never),
			...([none, none, none] as const),
			{ withTransaction: (work: (context: object) => unknown) => work({}) } as never,
			...([none, null, null] as const),
			service,
			{ issueBeforeDispatch: async () => undefined, currentFor: async () => second } as never,
			...([undefined, undefined, undefined, undefined, undefined, undefined] as const),
			{ listForOrder: async () => invoices } as never,
		);
		const answer = await orders.raise('ord_1', 'eInvoice', { id: 'adm_1', name: 'Staff' });
		expect(answer.outcome).toBe('raised');
		expect(sent).toMatchObject([{ DocDtls: { No: second.number } }]);
		const kept = repo.docs.filter((one) => one.status === 'active');
		expect(kept.map((one) => [one.documentNumber, one.irn])).toEqual([
			[INVOICE.number, theirs.irn],
			[second.number, IRN_RESULT.irn],
		]);
	});
});
