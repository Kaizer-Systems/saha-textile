import type { FixedAsset, TaxRuleEntry } from '@saha-textile/contracts';
import { starterTemplates } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { AssetUndoService } from '../src/assets/asset-undo.service';
import { AssetsService } from '../src/assets/assets.service';
import { cashPaymentsOver } from './cash-box-people';
import { dayChecks } from './day-checks';

/** The asset register over an in-memory store, with a ledger that remembers what was posted and turned round. */

export const AT = '2026-12-01T06:00:00.000Z';
export const NOW = new Date(AT);
/** What a refusal's response carries. */
export const refused = (code: string) => ({ response: { message: code } });
/** May close the books, so may post into a month closed for staff. */
export const owner = { userId: 'adm_owner', permissions: ['accounts.post', 'accounts.lock'] } as never;

const ledgerRow = (id: string, groupId: string, name: string, nature: string, roles: string[] = []) => ({
	id,
	groupId,
	name,
	nature,
	roles,
	active: true,
	handPosting: true,
	systemKey: null,
});
export const CHART = {
	groups: [
		{ id: 'g_fa', systemKey: 'fixed_assets', parentId: null, nature: 'asset', roles: [] },
		{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null, nature: 'asset', roles: ['bank_accounts'] },
		{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null, nature: 'asset', roles: ['cash_in_hand'] },
		{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null, nature: 'expense', roles: [] },
	],
	ledgers: [
		ledgerRow('led_furniture', 'g_fa', 'Furniture and fittings', 'asset'),
		ledgerRow('led_acc', 'g_fa', 'Accumulated depreciation', 'asset', ['accumulated_depreciation']),
		ledgerRow('led_hdfc', 'g_bank', 'HDFC current account', 'asset'),
		ledgerRow('led_till', 'g_cash', 'Till at Baranagar', 'asset'),
		ledgerRow('led_dep', 'g_exp', 'Depreciation', 'expense', ['depreciation']),
		ledgerRow('led_repairs', 'g_exp', 'Repairs and maintenance', 'expense'),
	],
};

/** A counter of ₹1,20,000 over ten years (₹1,000 a month), April to November charged. */
export const asset = (id: string, over: Partial<FixedAsset> = {}): FixedAsset => ({
	name: `Asset ${id}`,
	categoryKey: 'furniture',
	locationId: 'loc_bar',
	costINR: 120_000,
	putToUseOn: '2026-04-10',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 0,
	run: 'monthly',
	taxRatePct: 10,
	inputGst: 'claimed',
	reference: '',
	id,
	tag: `FA-${id}`,
	status: 'active',
	disposedOn: null,
	disposalINR: null,
	accumulatedPaise: 800_000,
	depreciatedThrough: '2026-11',
	charges: ['04', '05', '06', '07', '08', '09', '10', '11'].map((month) => ({
		month: `2026-${month}`,
		paise: 100_000,
	})),
	disposal: null,
	disposalRuns: 0,
	salesTakenBack: [],
	cancellation: null,
	assetLedgerId: 'led_furniture',
	acquisitionVoucherId: null,
	createdBy: 'adm_owner',
	createdAt: AT,
	updatedAt: AT,
	version: 3,
	...over,
});

/** The figures of a counter sold for ₹50,000 with 18% GST inside the State. */
export const FIGURES = {
	depreciationPaise: 0,
	accumulatedPaise: 800_000,
	bookValuePaise: 11_200_000,
	pricePaise: 5_000_000,
	cgstPaise: 450_000,
	sgstPaise: 450_000,
	igstPaise: 0,
	roundOffPaise: 0,
	receivedPaise: 5_900_000,
	extraGstPaise: 0,
	resultPaise: -6_200_000,
};
export const SALE = {
	invoiceNumber: 'AS/1',
	buyerName: 'Rina Das',
	buyerGstin: null,
	stateCode: '19',
	hsn: '94036000',
	gstRatePct: 18,
};
type Entry = NonNullable<FixedAsset['disposal']>;
export const disposalOf = (over: Partial<Entry> = {}): Entry => ({
	voucherId: 'jv_sale',
	journalNumber: null,
	bookedOn: '2026-11-20',
	figures: FIGURES,
	receivedInLedgerId: 'led_hdfc',
	sale: SALE,
	extraGst: null,
	gstRegistrationId: 'gst_wb',
	before: { accumulatedPaise: 700_000, depreciatedThrough: '2026-10', charges: [] },
	by: 'adm_owner',
	at: AT,
	...over,
});
export const sold = (id: string, over: Partial<FixedAsset> = {}, entry: Partial<Entry> = {}): FixedAsset =>
	asset(id, {
		status: 'disposed',
		disposedOn: '2026-11-20',
		disposalINR: 50_000,
		disposalRuns: 1,
		disposal: disposalOf(entry),
		...over,
	});

/** A regular GSTIN of West Bengal whose invoices show six HSN digits. */
export const REGISTRATION = {
	id: 'gst_wb',
	stateCode: '19',
	terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly', hsnDigits: 6 }],
};

type Voucher = Record<string, unknown>;
export interface AssetWorld {
	assets?: FixedAsset[];
	chart?: unknown;
	profile?: unknown;
	/** Vouchers by their key. */
	vouchers?: Record<string, Voucher>;
	/** What a search of the vouchers finds. */
	found?: Voucher[];
	registration?: unknown;
	registrationOf?: string | null;
	/** Left out: the starter rule sets; null: no rule sets at all. */
	rules?: Record<string, TaxRuleEntry[]> | null;
	filings?: unknown[] | null;
	numberProblem?: string | null;
	postFails?: unknown;
	saveFails?: unknown;
	hold?: string | null;
	dayOpen?: boolean;
	reversal?: unknown;
}

/** Every rule set's newest starter entries, by its code. */
export const starterRules = (): Record<string, TaxRuleEntry[]> =>
	Object.fromEntries(
		starterTemplates(AT).flatMap((template) => {
			const content = template.versions.at(-1)?.content;
			return content?.kind === 'taxRules' ? [[template.code, content.entries]] : [];
		}),
	);

export function assetWorld(world: AssetWorld = {}) {
	const store = new Map((world.assets ?? []).map((one) => [one.id, one]));
	const repo = {
		list: vi.fn(async (_options?: { cancelled?: boolean }) => [...store.values()]),
		get: vi.fn(async (id: string, _context?: unknown) => store.get(id) ?? null),
		count: async () => store.size,
		insert: vi.fn(async (next: FixedAsset, _context?: unknown) => void store.set(next.id, next)),
		save: vi.fn(async (next: FixedAsset, version: number, _context?: unknown) => {
			if (world.saveFails !== undefined) throw world.saveFails;
			if (store.get(next.id)?.version !== version) throw new Error('fixed_asset_changed');
			const saved = { ...next, version: version + 1 };
			store.set(next.id, saved);
			return saved;
		}),
	};
	let posted = 0;
	const followers: ((voucher: never, context: never) => Promise<void>)[] = [];
	const ledger = {
		chart: async () => world.chart ?? CHART,
		ensureRoleLedger: vi.fn(
			async (role: string, _name: string, _group: string, _by: string | null) => `led_${role}`,
		),
		post: vi.fn(async (request: { date: string }, _context: unknown, _by: string | null) => {
			if (world.postFails !== undefined) throw world.postFails;
			return { id: `jv_${++posted}`, date: request.date };
		}),
		undoHold: vi.fn(async (_keys: string[], _on: string) => world.hold ?? null),
		undoByKeys: vi.fn(async (_keys: string[], write: { on: string }, _context: unknown, _by: string | null) =>
			world.reversal === undefined ? { id: 'jv_back', date: write.on } : world.reversal,
		),
		dayOpenFor: vi.fn(
			async (_day: string, _source: string, _gst: string | null, _may: boolean) => world.dayOpen ?? true,
		),
		onPosted: (follow: never) => void followers.push(follow),
	};
	const books = {
		findVoucherByKey: async (key: string) => world.vouchers?.[key] ?? null,
		getVoucher: async (id: string) => Object.values(world.vouchers ?? {}).find((one) => one['id'] === id) ?? null,
		listVouchers: vi.fn(async (_query: unknown) => ({ items: world.found ?? [], total: 0 })),
	};
	const transactions = {
		withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
	};
	const company = {
		getProfile: async () => world.profile ?? null,
		getRegistration: async () => (world.registration === undefined ? REGISTRATION : world.registration),
	};
	const rules = world.rules === undefined ? starterRules() : world.rules;
	const service = new AssetsService(
		repo as never,
		ledger as never,
		books as never,
		transactions as never,
		company as never,
		{ registrationOf: async () => (world.registrationOf === undefined ? 'gst_wb' : world.registrationOf) } as never,
		rules && ({ ruleSetEntries: async (id: string) => rules[id] ?? [] } as never),
		world.filings === null ? null : ({ list: async () => world.filings ?? [] } as never),
		{ numberProblem: async () => world.numberProblem ?? null } as never,
		// The days' own rule, over books that start where the world's do.
		dayChecks({
			booksStartOn: (world.profile as { booksStartOn?: string } | null | undefined)?.booksStartOn ?? null,
		}),
		undefined,
		// `led_till` is the cash box at Baranagar.
		cashPaymentsOver(async () => [{ ledgerId: 'led_till', locationId: 'loc_bar' }], 'led_till'),
	);
	const undo = new AssetUndoService(
		repo as never,
		ledger as never,
		books as never,
		transactions as never,
		company as never,
	);
	undo.onModuleInit();
	/** The books telling everyone who follows them that a voucher was posted. */
	const tell = async (voucher: Voucher) => {
		for (const follow of followers) await follow(voucher as never, { session: 'tx' } as never);
	};
	return { service, undo, repo, ledger, books, store, tell };
}
