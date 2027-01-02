import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import {
	EDocSettings,
	OrderSettings,
	TaxInvoice,
	type DocumentIssuer,
	type EDocCall,
	type EDocument,
} from '@saha-textile/contracts';
import {
	EDocRefusedError,
	type EDocKeyStore,
	type EDocRepository,
	type EDocSecrets,
	type EInvoiceGateway,
	type EInvoiceResult,
	type OrderSettingsRepository,
	type ShippingRuleRepository,
	type ShopDetailsRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AnyEDocGateway, EDocGatewayFactory } from '../src/edocs/edoc-gateways';
import {
	EDOCS_STATUS_MAX_AGE_MS,
	EDOCS_STATUS_TOPIC,
	EDocsOrderBridge,
	eInvoicePortFrom,
	eWayBillPortFrom,
} from '../src/edocs/edocs-order-bridge';
import { EDocsService } from '../src/edocs/edocs.service';
import type { ChangeSignals } from '../src/infra/cluster/change-signals';
import { Draining } from '../src/infra/cluster/draining';
import { StartupTasks } from '../src/infra/cluster/startup-tasks';
import { clusterHarness } from './cluster-harness';
import { MemoryLeases, MemorySignals } from './cluster-memory-ports';
import { EINVOICE_LAW, EVERY_GST_YEAR, companyWithTurnover } from './einvoice-law-stubs';

/** Every path through the e-document settings, records and the order page's Generate (addendum 2, D1). */

const GSTIN = '19DBYPS6736R1ZZ';
const IRN: EInvoiceResult = {
	irn: 'b'.repeat(64),
	ackNo: '112410123456789',
	ackDate: '2026-11-23T10:05:00.000Z',
	signedQr: 'x.y.z',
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
	orderNumber: 'ST-2611-000001',
	seller: { name: 'K.R. Marketing', gstin: GSTIN, address: 'Barasat', stateCode: '19' },
	buyer: { name: 'Rang Mahal', gstin: '27AAKFR1234M1Z2', address: 'Linking Road, Mumbai', stateCode: '27' },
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
const KEYS = {
	provider: 'irisIrp' as const,
	environment: 'sandbox' as const,
	baseUrl: 'https://sandbox.example',
	userName: 'api-user',
	password: 'pw',
	clientId: 'client-1234',
	clientSecret: 'secret',
	publicKeyPem: '-----BEGIN PUBLIC KEY-----x-----END PUBLIC KEY-----',
	// Every path here starts without keys.
	expectedUpdatedAt: null,
};

interface Options {
	gstin?: string | null;
	shopFails?: boolean;
	gatewayKind?: 'eInvoice' | 'eWayBill';
	noGateway?: boolean;
	testThrows?: unknown;
	generate?: () => Promise<EInvoiceResult>;
	byDocument?: () => Promise<EInvoiceResult | null>;
	invoices?: TaxInvoice[];
	/** The company's 2025-26 PAN turnover (e-invoicing applies above RS-LIMITS' limit). */
	/** Null: nobody confirmed a turnover. */
	turnoverINR?: number | null;
	/** The years with that turnover; 2025-26 alone when left out. */
	turnoverYears?: string[];
	locations?: unknown[];
	/** What the printed invoice names as its seller, and whether every record behind it could be read. */
	paper?: Partial<DocumentIssuer>;
	paperWhole?: boolean;
	shop?: Record<string, unknown> | null;
	/** Settings › Shipping, for an order sent abroad; the shop's defaults when left out. */
	shippingRules?: Pick<ShippingRuleRepository, 'getSettings'>;
}

function setup(options: Options = {}) {
	let settings: EDocSettings | null = null;
	const docs: EDocument[] = [];
	const calls: EDocCall[] = [];
	const repo = {
		getSettings: async () => settings,
		saveSettings: async (s: EDocSettings) => ((settings = s), s),
		findActive: async (kind: string, id: string) =>
			docs.find((d) => d.kind === kind && d.documentId === id && d.status === 'active') ?? null,
		insert: async (d: EDocument) => void docs.push(d),
		change: async (id: string, change: Partial<EDocument>) => {
			const at = docs.findIndex((x) => x.id === id);
			docs[at] = { ...(docs[at] as EDocument), ...change };
			return docs[at];
		},
		list: async () => ({ rows: docs, total: docs.length }),
		logCall: async (c: EDocCall) => void calls.push(c),
		listCalls: async () => ({ rows: calls, total: calls.length }),
	} as unknown as EDocRepository;
	const stored = new Map<string, EDocSecrets>();
	const keys: EDocKeyStore = {
		available: true,
		put: async (g, p, s) => void stored.set(`${g}:${p}`, s),
		get: async (g, p) => stored.get(`${g}:${p}`) ?? null,
		remove: async (g, p) => void stored.delete(`${g}:${p}`),
	};
	const shop: ShopDetailsRepository = {
		get: async () => {
			if (options.shopFails) throw new Error('down');
			return 'shop' in options
				? (options.shop as never)
				: ({
						gstin: 'gstin' in options ? options.gstin : GSTIN,
						legalName: 'Legal',
						tradeName: 'K.R.',
					} as never);
		},
		save: async () => undefined,
		nameHome: async () => undefined,
	};
	let order = OrderSettings.parse({});
	const orderRepo: OrderSettingsRepository = {
		get: async () => order,
		read: async () => ({ settings: order, unreadable: [], reason: '' }),
		save: async (s) => (order = s),
	};
	const sent: unknown[] = [];
	const gateway: EInvoiceGateway = {
		test: async () => {
			if ('testThrows' in options) throw options.testThrows;
		},
		generate: async (_g, json) => (sent.push(json), (options.generate ?? (async () => IRN))()),
		cancel: async () => ({ cancelledAt: '' }),
		byDocument: async () => (options.byDocument ?? (async () => IRN))(),
		gstinDetails: async () => ({}) as never,
		eWayBillByIrn: async () => ({}) as never,
	};
	const factory = {
		build: (): AnyEDocGateway | null =>
			options.noGateway ? null : ({ kind: options.gatewayKind ?? 'eInvoice', gateway } as AnyEDocGateway),
	} as unknown as EDocGatewayFactory;
	const service = new EDocsService(
		repo,
		keys,
		shop,
		orderRepo,
		factory,
		EINVOICE_LAW as never,
		(options.turnoverINR === null
			? { getProfile: async () => ({}) }
			: companyWithTurnover(options.turnoverINR, options.turnoverYears)) as never,
	);
	const detailsOf = vi.fn(async () => ({
		whole: options.paperWhole ?? true,
		issuer: {
			legalName: 'Saha Textile Private Limited',
			tradeName: 'Saha Textile',
			addressLines: ['K.B. Bose Road', 'First floor'],
			city: 'Barasat',
			pin: '700124',
			phone: '+91 33 0000 0000',
			email: 'office@saha-textile.test',
			...options.paper,
		} as DocumentIssuer,
	}));
	/** One API copy's bridge over this setup's stores; `signals` follows the change records it is given. */
	const copy = (signals: ChangeSignals | null = null) =>
		new EDocsOrderBridge(
			service,
			{ listForOrder: async () => options.invoices ?? [] },
			{ detailsOf },
			null,
			signals,
			options.shippingRules,
		);
	const bridge = copy();
	const connect = async (path: 'irpDirect' | 'ewbDirect', enabledFrom: string | null = '2026-04-01') => {
		await service.saveKeys({ ...KEYS, path, provider: path === 'ewbDirect' ? 'nicEwb' : 'irisIrp' }, 'usr_1');
		const tested = await service.test(path, 'usr_1');
		const current = tested.settings ?? EDocSettings.parse({ gstin: GSTIN });
		await service.saveSettings(
			{
				eInvoicePath: path === 'irpDirect' ? path : current.eInvoicePath,
				eWayBillPath: path === 'ewbDirect' ? path : current.eWayBillPath,
				eWayBillWithEInvoice: true,
				eInvoiceEnabledFrom: enabledFrom,
				eWayBillThresholdINR: 50_000,
			},
			current.updatedAt,
			'usr_1',
		);
	};
	return {
		service,
		bridge,
		copy,
		detailsOf,
		docs,
		calls,
		sent,
		stored,
		connect,
		settings: () => settings,
		setSettings: (s: EDocSettings) => (settings = s),
	};
}

const order = (patch: Record<string, unknown> = {}) =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2611-000001',
		createdAt: '2026-11-22T10:00:00.000Z',
		buyer: { name: 'Rang Mahal', gstin: '27AAKFR1234M1Z2', email: 'a@b.test', mobile: { number: '9830012345' } },
		addresses: {
			delivery: {
				fullName: 'Rang Mahal',
				line1: 'Linking Road',
				city: 'Mumbai',
				postalCode: '400050',
				gstStateCode: '27',
			},
		},
		totalINR: 21_000,
		...patch,
	}) as never;

describe('e-document settings without a GSTIN, and their keys (addendum 2)', () => {
	it('works without a shop GSTIN only to say so', async () => {
		const { service } = setup({ gstin: null });
		expect(await service.view()).toMatchObject({ gstin: null, settings: null });
		expect(await service.eInvoiceEnabled()).toBe(false);
		expect(await service.automatic('eInvoice')).toBeNull();
		await expect(service.removeKeys('irpDirect', null)).rejects.toThrow('edoc_shop_gstin_needed');
		await service.recordForOrder(order(), 'eWayBill', 'manual', 'usr_1');
		expect(await setup({ shop: null }).service.gstin()).toBeNull();
	});

	it('refuses keys with no secrets at all, and dates a password only when one is typed', async () => {
		const { service, stored } = setup();
		await expect(
			service.saveKeys({ ...KEYS, path: 'irpDirect', password: '', clientId: '', clientSecret: '' }, null),
		).rejects.toBeInstanceOf(BadRequestException);
		stored.set(`${GSTIN}:irpProvider`, {
			password: 'pw',
			clientId: 'cid-9999',
			clientSecret: 's',
			publicKeyPem: null,
		});
		const view = await service.saveKeys(
			{ ...KEYS, path: 'irpProvider', provider: 'mastersIndia', password: '' },
			null,
		);
		expect(view.settings?.keys[0]).toMatchObject({ path: 'irpProvider', passwordSetOn: null, hasPublicKey: true });
	});

	it('switches a path back to by hand when its keys are removed, for either document', async () => {
		const { service, connect, settings } = setup();
		await connect('irpDirect');
		await connect('ewbDirect');
		expect(settings()).toMatchObject({ eInvoicePath: 'irpDirect', eWayBillPath: 'ewbDirect' });
		await service.removeKeys('irpDirect', null);
		await service.removeKeys('ewbDirect', null);
		expect(settings()).toMatchObject({ eInvoicePath: 'manual', eWayBillPath: 'manual', keys: [] });
		// Once more, with no keys there: nothing to name, and nothing changes.
		expect((await service.removeKeys('irpDirect', null)).settings).toMatchObject({
			eInvoicePath: 'manual',
			keys: [],
		});
	});

	it('needs keys and a buildable adapter to Test, and records each kind of failure', async () => {
		await expect(setup().service.test('irpDirect', null)).rejects.toBeInstanceOf(NotFoundException);
		const unbuildable = setup({ noGateway: true });
		await unbuildable.service.saveKeys({ ...KEYS, path: 'irpDirect' }, null);
		await expect(unbuildable.service.test('irpDirect', null)).rejects.toBeInstanceOf(NotFoundException);
		for (const [thrown, code, message] of [
			[new EDocRefusedError('2172', 'Wrong password'), '2172', 'Wrong password'],
			[new Error('boom'), 'error', 'boom'],
			['plain', 'error', 'error'],
		] as const) {
			const { service, calls } = setup({ testThrows: thrown });
			await service.saveKeys({ ...KEYS, path: 'irpDirect' }, null);
			await service.test('irpDirect', null);
			expect(calls.at(-1)).toMatchObject({ ok: false, code, message, by: 'system' });
		}
	});

	it('finds no automatic path when the chosen path has no keys or no adapter', async () => {
		const made = setup();
		made.setSettings(EDocSettings.parse({ gstin: GSTIN, eInvoicePath: 'irpDirect' }));
		expect(await made.service.automatic('eInvoice')).toBeNull();
		const unbuildable = setup();
		await unbuildable.connect('irpDirect');
		(unbuildable.stored as Map<string, EDocSecrets>).clear();
		expect(await unbuildable.service.automatic('eInvoice')).toBeNull();
	});

	it('lists records and the activity log', async () => {
		const { service } = setup();
		expect(await service.list({ kind: 'eInvoice' } as never)).toEqual({ rows: [], total: 0 });
		expect(await service.activity(1)).toEqual({ rows: [], total: 0 });
	});
});

describe('recording what was generated (D1)', () => {
	it('keeps an IRN made automatically, against the order before it has an invoice, dated today without an order date', async () => {
		const { service, docs, calls } = setup();
		const irn = { irn: IRN.irn, ackNo: IRN.ackNo, ackDate: IRN.ackDate, signedQr: IRN.signedQr };
		await service.recordForOrder(order({ eInvoice: irn, createdAt: undefined }), 'eInvoice', 'irpDirect', 'usr_1');
		expect(docs[0]).toMatchObject({
			kind: 'eInvoice',
			irn: IRN.irn,
			generatedAt: IRN.ackDate,
			ewbNumber: null,
			documentId: 'ord_1',
		});
		expect(calls.at(-1)).toMatchObject({ action: 'generate' });
		await service.recordForOrder(order({ eInvoice: null }), 'eInvoice', 'manual', 'usr_1', INVOICE);
		expect(docs.at(-1)).toMatchObject({ irn: null, generatedAt: null, documentNumber: INVOICE.number });
		await service.recordForOrder(order({ eWayBill: null, totalINR: undefined }), 'eWayBill', 'manual', 'usr_1');
		expect(docs.at(-1)).toMatchObject({ ewbNumber: null, validUntil: null, valueINR: null });
	});
});

describe('Generate on the order page through an automatic path (D1, AE7)', () => {
	it('starts quietly even when the shop can’t be read, and answers both ports', async () => {
		// The labels load as a start-up task every copy runs (`read`); a failure is logged and the start goes on.
		const tasks = (holder: string) =>
			new StartupTasks(
				new MemoryLeases(),
				new MemorySignals(),
				holder,
				{ startupTasks: true },
				new Draining({ drainDelayMs: 0 }),
			);
		vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const failing = setup({ shopFails: true });
		const failingTasks = tasks('copy-a');
		Object.assign(failing.bridge, { startup: failingTasks });
		failing.bridge.onModuleInit();
		await expect(failingTasks.runAll()).resolves.toMatchObject([{ name: 'edocs-status', outcome: 'failed' }]);
		const { bridge, connect } = setup({ invoices: [INVOICE] });
		await connect('irpDirect');
		const startTasks = tasks('copy-b');
		Object.assign(bridge, { startup: startTasks });
		bridge.onModuleInit();
		await expect(startTasks.runAll()).resolves.toEqual([
			{ name: 'edocs-status', outcome: 'done', detail: 'e-invoice connected, e-way bill by hand' },
		]);
		setup({}).bridge.onModuleInit();
		const other = setup({ invoices: [INVOICE] });
		await other.connect('ewbDirect');
		const otherTasks = tasks('copy-c');
		Object.assign(other.bridge, { startup: otherTasks });
		other.bridge.onModuleInit();
		await expect(otherTasks.runAll()).resolves.toEqual([
			{ name: 'edocs-status', outcome: 'done', detail: 'e-invoice by hand, e-way bill connected' },
		]);
		vi.restoreAllMocks();
		const eInvoice = eInvoicePortFrom(bridge);
		const eWayBill = eWayBillPortFrom(bridge);
		expect([eInvoice.connected, eWayBill.connected]).toEqual([true, false]);
		expect(await eInvoice.raise(order())).toMatchObject({ kind: 'raised' });
		expect(await eWayBill.raise(order())).toEqual({ kind: 'notConnected' });
	});

	it('shows the same Connected label in every API copy once one copy changes the settings (N-09)', async () => {
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		a.signals.start();
		b.signals.start();
		try {
			const { copy, connect } = setup({ invoices: [INVOICE] });
			const [here, there] = [copy(a.signals), copy(b.signals)];
			await Promise.all([here.refresh(), there.refresh()]);
			expect([here.connected('eInvoice'), there.connected('eInvoice')]).toEqual([false, false]);
			await connect('irpDirect');
			// Settings › E-invoice saved in copy A, as the controller does after each change.
			await here.changed();
			expect(here.connected('eInvoice')).toBe(true);
			expect(a.records.versionsOf.get(EDOCS_STATUS_TOPIC)).toBe(1);
			await vi.waitFor(() => expect(there.connected('eInvoice')).toBe(true));
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});

	it('loads a label again behind the first read past its age, and keeps the last one when that load fails', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			const { bridge, connect, service } = setup({ invoices: [INVOICE] });
			await bridge.refresh();
			await connect('irpDirect');
			// Fresh, so the change made without a signal waits for the label's age.
			expect(bridge.connected('eInvoice')).toBe(false);
			vi.setSystemTime(Date.now() + EDOCS_STATUS_MAX_AGE_MS);
			expect(bridge.connected('eInvoice')).toBe(false);
			await vi.waitFor(() => expect(bridge.connected('eInvoice')).toBe(true));
			const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
			vi.spyOn(service, 'automatic').mockRejectedValue(new Error('database down'));
			vi.setSystemTime(Date.now() + EDOCS_STATUS_MAX_AGE_MS);
			expect(bridge.connected('eInvoice')).toBe(true);
			await vi.waitFor(() =>
				expect(warn).toHaveBeenCalledWith('The e-document labels were not loaded again: database down'),
			);
			expect(bridge.connected('eInvoice')).toBe(true);
			// Without change records a save only reloads this copy.
			vi.mocked(service.automatic).mockResolvedValue(null);
			await bridge.changed();
			expect(bridge.connected('eInvoice')).toBe(false);
		} finally {
			vi.useRealTimers();
			vi.restoreAllMocks();
		}
	});

	it('leaves an automatic e-way bill by hand until Part B comes from the courier, and a wrong adapter too', async () => {
		const ewb = setup({ invoices: [INVOICE] });
		await ewb.connect('ewbDirect');
		expect(await ewb.bridge.raise(order(), 'eWayBill')).toEqual({ kind: 'notConnected', why: 'part_b_needed' });
		expect(ewb.calls.at(-1)).toMatchObject({ code: 'part_b_needed', documentNumber: INVOICE.number });
		const wrong = setup({ invoices: [INVOICE], gatewayKind: 'eWayBill' });
		await wrong.connect('irpDirect');
		expect(await wrong.bridge.raise(order(), 'eInvoice')).toMatchObject({ kind: 'notConnected' });
	});

	it('cites the shipped invoice when none waits, and refuses where the law asks for no e-invoices', async () => {
		const shipped = { ...INVOICE, shipmentId: 'shp_1' };
		// ₹3 crore of PAN turnover in every year: below RS-LIMITS' e-invoice limit on the invoice's date.
		const under = { turnoverINR: 30_000_000, turnoverYears: EVERY_GST_YEAR };
		const { bridge, connect, calls } = setup({ invoices: [shipped], ...under });
		await connect('irpDirect', null);
		expect(await bridge.raise(order(), 'eInvoice')).toEqual({ kind: 'refused', message: 'einvoice_not_enabled' });
		expect(calls.at(-1)).toMatchObject({ code: 'einvoice_not_enabled' });
	});

	it('says that it can’t be told yet while earlier years are not confirmed (SA-02)', async () => {
		const { bridge, connect, calls } = setup({ invoices: [INVOICE], turnoverINR: 30_000_000 });
		await connect('irpDirect', null);
		expect(await bridge.raise(order(), 'eInvoice')).toEqual({
			kind: 'refused',
			message: 'einvoice_turnover_incomplete',
		});
		expect(calls.at(-1)).toMatchObject({ code: 'einvoice_turnover_incomplete' });
	});

	it('says that nobody confirmed a turnover, never that the law asks for none (NB-40)', async () => {
		const { bridge, connect } = setup({ invoices: [INVOICE], turnoverINR: null });
		await connect('irpDirect', null);
		expect(await bridge.raise(order(), 'eInvoice')).toEqual({
			kind: 'refused',
			message: 'einvoice_turnover_unconfirmed',
		});
	});

	it('falls back to by hand when the IRP doesn’t answer, or its earlier IRN can’t be fetched', async () => {
		for (const thrown of [new Error('timeout'), 'no answer']) {
			const { bridge, connect, calls } = setup({
				invoices: [INVOICE],
				generate: async () => {
					throw thrown;
				},
			});
			await connect('irpDirect');
			expect(await bridge.raise(order(), 'eInvoice')).toEqual({ kind: 'notConnected', why: 'unreachable' });
			expect(calls.at(-1)).toMatchObject({ code: 'unreachable' });
		}
		for (const byDocument of [async () => null, async () => Promise.reject(new Error('gone'))]) {
			const { bridge, connect, calls } = setup({
				invoices: [INVOICE],
				generate: async () => {
					throw new EDocRefusedError('2150', 'Duplicate IRN');
				},
				byDocument,
			});
			await connect('irpDirect');
			expect(await bridge.raise(order(), 'eInvoice')).toEqual({
				kind: 'notConnected',
				why: 'duplicate_not_found',
			});
			expect(calls.at(-1)).toMatchObject({ code: 'duplicate_not_found' });
		}
	});

	it('names the seller as the printed invoice does, of the invoice’s own day and not of today', async () => {
		const { bridge, connect, sent, detailsOf } = setup({
			invoices: [INVOICE],
			shop: {
				gstin: GSTIN,
				legalName: 'Saha Textile Retail Private Limited',
				phone: '1',
				email: 'new@saha-textile.test',
			},
		});
		await connect('irpDirect');
		await bridge.raise(order(), 'eInvoice');
		expect(detailsOf).toHaveBeenCalledExactlyOnceWith({
			doc: 'taxInvoice',
			id: INVOICE.id,
			locationId: INVOICE.locationId,
			registrationId: INVOICE.gstRegistrationId,
			issuedAt: INVOICE.createdAt,
			day: INVOICE.date,
		});
		expect(sent[0]).toMatchObject({
			SellerDtls: {
				Gstin: GSTIN,
				LglNm: 'Saha Textile Private Limited',
				TrdNm: 'Saha Textile',
				Addr1: 'K.B. Bose Road, First floor',
				Loc: 'Barasat',
				Pin: 700124,
			},
		});
	});

	it('fills the seller from what is known, with stand-ins where nothing is', async () => {
		const { bridge, connect, sent } = setup({
			invoices: [INVOICE],
			paper: { legalName: 'K.R. Marketing', addressLines: [], city: '', pin: '', phone: '', email: '' },
		});
		await connect('irpDirect');
		await bridge.raise(order({ buyer: undefined }), 'eInvoice');
		expect(sent[0]).toMatchObject({
			SellerDtls: { LglNm: 'K.R. Marketing', Addr1: 'Barasat', Loc: 'NA' },
			BuyerDtls: { LglNm: 'Rang Mahal', Addr1: 'Linking Road', Loc: 'Mumbai', Pin: 400050, Stcd: '27' },
		});
	});

	it('sends nothing to the portal while a record the paper is made of can’t be read', async () => {
		const { bridge, connect, sent } = setup({ invoices: [INVOICE], paperWhole: false });
		await connect('irpDirect');
		await expect(bridge.raise(order(), 'eInvoice')).rejects.toThrow('documents_unavailable');
		expect(sent).toEqual([]);
	});

	const surat = {
		fullName: 'Rang Mahal',
		line1: '14 Ring Road',
		city: 'Surat',
		postalCode: '395 002',
		gstStateCode: '24',
		country: 'IN',
	};
	const mumbai = {
		fullName: 'Rang Mahal, Bandra store',
		line1: 'Linking Road',
		city: 'Mumbai',
		postalCode: '400050',
		gstStateCode: '27',
		country: 'IN',
	};
	const billedTo = {
		name: 'Rang Mahal',
		line1: 'Linking Road',
		line2: null,
		city: 'Mumbai',
		postalCode: '400050',
		stateCode: '27',
	};

	it('names the buyer at the address the invoice is made out to, whole, wherever the parcel goes', async () => {
		const { bridge, connect, sent } = setup({ invoices: [{ ...INVOICE, billedTo }] });
		await connect('irpDirect');
		// The invoice's own copy is sent, whatever stands on the order now.
		await bridge.raise(order({ addresses: { billing: surat, delivery: surat } }), 'eInvoice');
		expect(sent[0]).not.toHaveProperty('ShipDtls');
		expect(sent[0]).toMatchObject({
			BuyerDtls: { Addr1: 'Linking Road', Loc: 'Mumbai', Pin: 400050, Stcd: '27', Pos: '27' },
		});
	});

	it('sends the parcel’s own address as "Ship to" when the invoice keeps one, and refuses one without its PIN', async () => {
		const shippedTo = {
			name: 'Rang Mahal',
			line1: '14 Ring Road',
			line2: null,
			city: 'Surat',
			postalCode: '395 002',
			stateCode: '24',
		};
		const away = setup({ invoices: [{ ...INVOICE, billedTo, shippedTo }] });
		await away.connect('irpDirect');
		await away.bridge.raise(order(), 'eInvoice');
		expect(away.sent[0]).toMatchObject({
			BuyerDtls: { Addr1: 'Linking Road', Loc: 'Mumbai', Pin: 400050, Stcd: '27', Pos: '27' },
			ShipDtls: {
				Gstin: 'URP',
				LglNm: 'Rang Mahal',
				Addr1: '14 Ring Road',
				Loc: 'Surat',
				Pin: 395002,
				Stcd: '24',
			},
			ValDtls: { AssVal: 20_000, IgstVal: 1_000, CgstVal: 0, SgstVal: 0, TotInvVal: 21_000 },
		});
		const lacking = setup({
			invoices: [{ ...INVOICE, billedTo, shippedTo: { ...shippedTo, postalCode: '', stateCode: null } }],
		});
		await lacking.connect('irpDirect');
		expect(await lacking.bridge.raise(order(), 'eInvoice')).toEqual({
			kind: 'refused',
			message: 'delivery_address_pin, delivery_address_state',
		});
		expect(lacking.sent).toEqual([]);
	});

	it('takes the address of an older invoice from its order only when it is in the invoice’s State, and never guesses', async () => {
		const old = setup({ invoices: [INVOICE] });
		await old.connect('irpDirect');
		// Billed in Mumbai, sent to Surat: the billing address, whole, and the parcel's beside it.
		await old.bridge.raise(order({ addresses: { billing: mumbai, delivery: surat } }), 'eInvoice');
		expect(old.sent[0]).toMatchObject({
			BuyerDtls: { Addr1: 'Linking Road', Loc: 'Mumbai', Pin: 400050, Stcd: '27' },
		});
		expect(old.sent[0]).toMatchObject({
			ShipDtls: { Addr1: '14 Ring Road', Loc: 'Surat', Pin: 395002, Stcd: '24' },
		});
		// The invoice is for Maharashtra and the order's billing address is in Gujarat, or there is none.
		for (const addresses of [{ billing: surat, delivery: mumbai }, undefined]) {
			const answer = await old.bridge.raise(order({ addresses }), 'eInvoice');
			expect(answer).toEqual({ kind: 'refused', message: 'billed_address_unknown' });
			expect(old.calls.at(-1)).toMatchObject({ ok: false, code: 'billed_address_unknown' });
		}
		expect(old.sent).toHaveLength(1);
	});

	it('sends no invoice whose address lacks a PIN or a State, and says which', async () => {
		for (const [lacks, message] of [
			[{ postalCode: '' }, 'billed_address_pin'],
			[{ postalCode: '040005' }, 'billed_address_pin'],
			[{ stateCode: null }, 'billed_address_state'],
			[{ postalCode: '4000', stateCode: null }, 'billed_address_pin, billed_address_state'],
		] as const) {
			const { bridge, connect, sent, calls } = setup({
				invoices: [{ ...INVOICE, billedTo: { ...billedTo, ...lacks } }],
			});
			await connect('irpDirect');
			expect(await bridge.raise(order(), 'eInvoice')).toEqual({ kind: 'refused', message });
			expect(calls.at(-1)).toMatchObject({ ok: false, message });
			expect(sent).toEqual([]);
		}
	});

	it('a parcel abroad under export off: the address in India the invoice is made out to, with no "Ship to"', async () => {
		const london = {
			fullName: 'Rang Mahal UK',
			line1: '3 Drummond Street',
			city: 'London',
			postalCode: 'NW1 2HP',
			country: 'GB',
		};
		const shippingRules = {
			getSettings: async () => ({ abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' }) as never,
		};
		const made = setup({ invoices: [INVOICE], shippingRules });
		await made.connect('irpDirect');
		await made.bridge.raise(order({ addresses: { billing: mumbai, delivery: london } }), 'eInvoice');
		expect(made.sent[0]).toMatchObject({
			TranDtls: { SupTyp: 'B2B' },
			BuyerDtls: { Addr1: 'Linking Road', Loc: 'Mumbai', Pin: 400050, Stcd: '27', Pos: '27' },
			ValDtls: { AssVal: 20_000, IgstVal: 1_000, CgstVal: 0, SgstVal: 0, TotInvVal: 21_000 },
		});
		expect(made.sent[0]).not.toHaveProperty('ShipDtls');
	});
});
