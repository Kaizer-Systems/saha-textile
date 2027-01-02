import {
	Attendance,
	CashSettings,
	GiftCardSettings,
	GstReturnFiling,
	InsightSettings,
	LanguageRecord,
	MatchRule,
	MediaRoleDefinition,
	MoneyLanding,
	OrderPayment,
	PaperLeaf,
	PaymentMethodNode,
	PayrollRulesVersion,
	PromotionalSmsHoursRule,
	ShareLink,
} from '@saha-textile/contracts';
import * as contracts from '@saha-textile/contracts';
import type { Schema } from 'mongoose';
import { describe, expect, it } from 'vitest';

import * as models from '../src/models/index';

/**
 * Stored rows against the contracts they are read with (audit 2 A-32, approved 12 Dec 2026).
 *
 * The admin product page answered 500 for most variants because their pictures were saved before
 * `media.primaryVersionId` existed: the model let a row lack the key, the domain contract promised it (as
 * `null` by default), and the adapter cast the row to the domain shape instead of mapping it. This walks every
 * model's fields against the contract its rows become, so the same mismatch cannot hide in another collection:
 *
 * - `missing`: rows may lack the field (not required, no default) and the contract refuses a missing key;
 * - `filled only when parsed`: rows may lack the field and the contract promises it through a default, which
 *   reaches the code only when the adapter parses the row, never when it casts it;
 * - `free-form`: the model stores the field as `Mixed`, so nothing checks the keys the contract expects inside.
 *
 * The fix for the first two is the A-32 pattern: the model declares the default (`default: null` for "none") so
 * every new or re-saved row carries the key, the adapter maps a missing value at the boundary, and a release step
 * writes the key on the rows saved before. The lists below are today's known cases outside the catalogue,
 * left to the areas that own them; each must match exactly, so fixing one means deleting its line.
 */

/** The parts of a Mongoose schema path the walk reads. */
interface PathInfo {
	instance: string;
	isRequired?: boolean;
	defaultValue?: unknown;
	schema?: Schema;
}

/** The parts of a zod 4 schema the walk reads. */
interface ZodNode {
	_zod: {
		def: {
			type: string;
			shape?: Record<string, ZodNode>;
			innerType?: ZodNode;
			in?: ZodNode;
			element?: ZodNode;
			getter?: () => ZodNode;
		};
		/** `optional` or `defaulted` when the key may be missing on input. */
		optin?: string;
		/** `optional` when the parsed value may lack the key. */
		optout?: string;
	};
}

interface WalkableModel {
	modelName: string;
	schema: Schema;
}

const exportedModels = (Object.values(models) as unknown[]).filter(
	(value): value is WalkableModel => typeof value === 'function' && 'modelName' in value && 'schema' in value,
);

const node = (schema: unknown): ZodNode => schema as ZodNode;

/** Models whose rows are read with a contract of another name, as well as or instead of their own. */
const READ_WITH: Readonly<Record<string, readonly ZodNode[]>> = {
	BankMatchRule: [node(MatchRule)],
	CashSetting: [node(CashSettings)],
	GiftCardSetting: [node(GiftCardSettings)],
	GstReturn: [node(GstReturnFiling)],
	InsightSetting: [node(InsightSettings)],
	Language: [node(LanguageRecord)],
	LedgerSetting: [node(MoneyLanding)],
	MediaRole: [node(MediaRoleDefinition)],
	MediaShareLink: [node(ShareLink)],
	// A leaf is entered or cancelled, and its contract has a shape for each: both are walked.
	PaperLeaf: PaperLeaf.options.map(node),
	Payment: [node(OrderPayment)],
	PaymentMethod: [node(PaymentMethodNode)],
	PayrollAttendance: [node(Attendance)],
	PayrollRules: [node(PayrollRulesVersion)],
	PromotionalSmsHours: [node(PromotionalSmsHoursRule)],
};

/**
 * Models no contract reads: bookkeeping rows, counters, outboxes, credentials and stored summaries, read by hand
 * into core-domain types or used only inside the adapter. A new model is listed here or read with a contract.
 */
const NOT_READ_WITH_A_CONTRACT = new Set([
	'AnalyticsDailyAggregate',
	// A counter each cash check of a buyer and a day passes through in turn: written, never read.
	'CashTurn',
	'ChangeSignal',
	// A country taken off the shop, read by hand inside its repository.
	'CountryNotOffered',
	'CouponUse',
	// The shop's shared critical CSS answers: read into core-domain records inside the store; the API answers with its own contract.
	'CriticalCss',
	'CustomerWallet',
	'EDocKeys',
	'EDocSession',
	'GiftCardWrongCode',
	'GstAnnualNote',
	'InsightChart',
	// A change of an attribute until its products have followed it, read by hand into the core-domain record.
	'AttributeChange',
	// The orders whose Business Insights rows are out of date: a queue only the insights repository reads.
	'InsightOrderChange',
	'InventoryLedger',
	'JobLease',
	'JobRun',
	// Who looked at a late entry, and when: joined to the entry's audit line inside its repository.
	'KeyedLateMark',
	'LegalPageRevision',
	'LocationVersion',
	'MailboxOutbox',
	'MediaFavourite',
	'MessageOutbox',
	'OpeningStock',
	'PageLayoutRevision',
	'PasswordCredential',
	// A sign-in message waiting to be prepared, its address sealed: read by hand into the core-domain record.
	'PendingAccountMessage',
	'PendingContactChange',
	'PendingSignup',
	'PinCredential',
	'PostalPlace',
	// A bundle builder preview code's hash, target and expiry: read only inside the page layout repository.
	'PreviewCode',
	// Offer SMS counted per number in 24 hours, for the countries that limit them: read only inside its repository.
	'PromotionalSmsCount',
	'PurchaseInvoice',
	'ReleaseMarker',
	'ReleaseMigration',
	'SearchCheck',
	'SearchOutbox',
	// The products of a large ask, until the worker has put them on the queue: read only inside the queue's repository.
	'SearchRequestList',
	'SearchQueryAggregate',
	// Back-in-stock requests whose email went: only counted by Business Insights' demand score (owner, 23 Dec 2026).
	'SentStockAlert',
	'Sequence',
	'SharedCertificate',
	// The servers' health watchers' reports and rotation: read only inside their repository (R3-E d).
	'ServerWatch',
	'ShippingProviderConfig',
	// A staff ID once given out: only its key is asked for.
	'StaffIdReservation',
	'SiteSetting',
	'StockAdjustment',
	// F-19: a return's payment, read by hand into core-domain's StatutoryPaymentRecord.
	'StatutoryPayment',
	'StorageReservation',
	// The keys of each supplier bill (`supplier-bill-register.repository.ts`): read only inside the register.
	'SupplierBillKey',
	'SupplierItemCode',
	// What is used of a supplier's credit note, in whole paise: a core-domain record.
	'SupplierReturnNote',
	// A message still to be sent after a change: ids and names, read by hand into the core-domain record.
	'WaitingMessage',
	// The key of a save that added something: who, where and what it added, read by hand into the core-domain row.
	'OnceKey',
	'YearClose',
]);

/**
 * A field a loose schema names only so a filter on it is not dropped (`strictQuery`). It was in the contract from the
 * contract's first day and the repository saves the whole contract value, so no stored row lacks it.
 */
const SAVED_WHOLE = 'in the contract from its first day and saved whole';
/** The adapter reads the row through the contract's own `parse`, so an older row gets the default there. */
const READ_BY_PARSE = 'filter field; its repository reads the row by parsing it, which fills the default';
/** One line of `paperLeaves` is a used or a cancelled leaf: the repository writes it whole and parses it by its state. */
const USED_LEAF = 'only a used leaf has it; the parse asks for it by the state';
const CANCELLED_LEAF = 'only a cancelled leaf has it; the parse asks for it by the state';
/** A business that only buys from us has no supplier side: `toSupplier` names what is missing (`SupplierIncompleteError`). */
const NOT_YET_A_SUPPLIER = 'a party without its supplier side is refused by name, never read as a supplier with holes';

/**
 * Mismatches found on 12 Dec 2026 outside the catalogue, left to the areas that own them. Most are index fields that
 * a loose schema declares without `required` while the repository writes whole contract values; a row saved before
 * the field existed would still fail its read.
 */
const KNOWN_MISMATCHES: Readonly<Record<string, string>> = {
	'ExpenseClaim.paidAt: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'ExpenseClaim.payBack: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'ExpenseClaim.payBoxId: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'ExpenseClaim.staffUserId: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'ExpenseClaim.status: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'FeeInvoice.methodRowId: missing': 'index field, loose schema (bank.model.ts)',
	'FeeInvoice.month: missing': 'index field, loose schema (bank.model.ts)',
	'FixedAsset.method: filled only when parsed': READ_BY_PARSE,
	'FixedAsset.residualINR: missing': `filter field, loose schema (bank.model.ts); ${SAVED_WHOLE}`,
	'FixedAsset.status: missing': `filter field, loose schema (bank.model.ts); ${SAVED_WHOLE}`,
	'FixedAsset.tag: missing': 'index field, loose schema (bank.model.ts)',
	'FixedAsset.version: missing': `filter field, loose schema (bank.model.ts); ${SAVED_WHOLE}`,
	'GstReturnDraft.gstRegistrationId: missing': 'index field, loose schema (bank.model.ts)',
	'GstReturnDraft.month: missing': 'index field, loose schema (bank.model.ts)',
	'GstReturnDraft.returnType: missing': 'index field, loose schema (bank.model.ts)',
	'Gstr2bImport.gstRegistrationId: missing': 'index field, loose schema (bank.model.ts)',
	'Gstr2bImport.month: missing': 'index field, loose schema (bank.model.ts)',
	'IssuedNumber.holder.id: missing': 'a holder is written whole, kind and id together (issued-number.model.ts)',
	'IssuedNumber.holder.kind: missing': 'a holder is written whole, kind and id together (issued-number.model.ts)',
	'LedgerEntry.agreement: filled only when parsed': READ_BY_PARSE,
	'LedgerEntry.documentType: missing': `filter field, loose schema (orders-build.model.ts); ${SAVED_WHOLE}`,
	'LedgerEntry.kind: missing': `filter field, loose schema (orders-build.model.ts); ${SAVED_WHOLE}`,
	'LedgerEntry.note: filled only when parsed': READ_BY_PARSE,
	'LedgerEntry.reversalOf: filled only when parsed': READ_BY_PARSE,
	'MailboxAccess.rights: missing':
		'rows from before 19 Nov 2026 are read through legacyMailboxRights before the parse',
	'PaperLeaf.invoiceId: missing': USED_LEAF,
	'PaperLeaf.orderId: missing': USED_LEAF,
	'PaperLeaf.reason: missing': CANCELLED_LEAF,
	'PaperLeaf.reportedLater: missing': USED_LEAF,
	'Payment.collector: filled only when parsed': READ_BY_PARSE,
	'Payment.proofMediaId: filled only when parsed': READ_BY_PARSE,
	'Payment.receiptNumber: filled only when parsed': READ_BY_PARSE,
	'Payment.receivedOn: missing': `filter field, loose schema (orders-build.model.ts); ${SAVED_WHOLE}`,
	'PaymentVoucher.reverseChargeTaxINR: missing': `filter field, loose schema (self-invoices.model.ts); ${SAVED_WHOLE}`,
	'PayrollRun.month: missing': 'index field, loose schema (bank.model.ts)',
	'SearchTerm.revision: filled only when parsed': `written by the first save after 24 Dec 2026; ${READ_BY_PARSE}`,
	'SelfInvoice.date: missing': `filter field, loose schema (self-invoices.model.ts); ${SAVED_WHOLE}`,
	'SelfInvoice.gstRegistrationId: missing': `filter field, loose schema (self-invoices.model.ts); ${SAVED_WHOLE}`,
	'SelfInvoice.status: missing': `filter field, loose schema (self-invoices.model.ts); ${SAVED_WHOLE}`,
	'Settlement.bankAccountId: missing': `filter field, loose schema (bank.model.ts); ${SAVED_WHOLE}`,
	'Settlement.kind: missing': 'index field, loose schema (bank.model.ts)',
	'Settlement.payoutReference: missing': 'index field, loose schema (bank.model.ts)',
	'Settlement.provider: missing': 'index field, loose schema (bank.model.ts)',
	'Shipment.deliveredOn: filled only when parsed': 'declared without a default (orders-build.model.ts)',
	'Shipment.shippedOn: missing': 'declared without required (orders-build.model.ts)',
	'Shipment.status: filled only when parsed': READ_BY_PARSE,
	'Supplier.address: missing': NOT_YET_A_SUPPLIER,
	'Supplier.paymentTermsDays: missing': NOT_YET_A_SUPPLIER,
	'Supplier.taxType: missing': NOT_YET_A_SUPPLIER,
	'Supplier.usesItemCodes: missing': NOT_YET_A_SUPPLIER,
	'SupplierPayment.mode: missing': `filter field, loose schema (purchasing.model.ts); ${SAVED_WHOLE}`,
	'TaxInvoice.locationId: missing': `filter field, loose schema (ledger.model.ts); ${SAVED_WHOLE}`,
	'TaxInvoice.status: filled only when parsed': READ_BY_PARSE,
	'TdsChallan.code: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'TdsChallan.month: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'TdsDeduction.code: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'TdsDeduction.date: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
	'TdsDeduction.source: missing': `filter field, loose schema (cash.model.ts); ${SAVED_WHOLE}`,
};

/**
 * Free-form fields whose contract expects keys inside. The walk cannot see into them, so their adapters must map
 * the inner shape. The variant's profiles are mapped key by key in `toVariant` (merchandising.repository.ts); the
 * others are listed as found on 12 Dec 2026, unchecked, for the areas that own them. The money fields added since
 * (agreement, setOff, attempts, undone, credit, reminders, source) are read by parsing the whole row, which checks what is
 * inside.
 */
const KNOWN_FREE_FORM: Readonly<Record<string, readonly string[]>> = {
	AddonTemplate: ['fields', 'label', 'sizeGuide'],
	AdminInvite: ['places'],
	AdminUser: ['adminProfile'],
	AttributeDefinition: ['filterConfig', 'label', 'terms'],
	AuditLog: ['diffs'],
	BuilderPage: ['pending', 'settings'],
	BundlePriceMethod: ['help', 'inputs', 'name', 'rules'],
	Cart: ['lines'],
	Category: ['name'],
	CategoryFacetConfig: ['facets'],
	ConsentEvent: ['categories'],
	ContentBlock: ['images', 'link'],
	Coupon: ['channels'],
	Customer: ['addresses', 'consent', 'contacts', 'measurementProfiles', 'savedSizes'],
	DocumentFormat: ['blocks'],
	FaqEntry: ['answer', 'question'],
	LedgerEntry: ['agreement', 'setOff', 'used'],
	MediaAsset: [
		'cutFrom',
		'derivatives',
		'focal',
		'keptFiles',
		'renditions',
		'replacing',
		'text',
		'uploadedBy',
		'versions',
	],
	MediaProfile: ['minSize', 'shape'],
	MediaRole: ['aspect'],
	Order: [
		'addresses',
		'balance',
		'buyer',
		'disputeHolds',
		'giftCards',
		'lines',
		'moneyLeft',
		'parcelState',
		'promotionsApplied',
		'shipping',
		'statusTimeline',
	],
	PartyOpening: ['broughtIn'],
	PaymentRequest: ['attempts'],
	Product: [
		'addons',
		'attributes',
		'description',
		'estimatedDeliveryText',
		'freeWith',
		'lifecycle',
		'media',
		'optionGroups',
		'quickLengths',
		'ratingsSummary',
		'replacementTarget',
		'shippingDefaults',
		'title',
		'variations',
		'videos',
	],
	ProductBundle: ['extras', 'levels', 'pricing', 'saleWindow', 'stock', 'styledPhoto'],
	ProductDraft: ['changes'],
	ProductVariant: ['shippingProfile', 'taxProfile'],
	Promotion: ['conditions'],
	RatingAggregate: ['buckets'],
	Settlement: ['undone'],
	ShippingRuleSet: ['draft', 'testCarts'],
	ShippingRuleSetVersion: ['acceptedChanges', 'body'],
	ShopEvent: ['launch', 'launchReport', 'sale', 'saleRecord'],
	StoreLocation: ['geo'],
	Supplier: ['address', 'msme'],
	TaxInvoice: ['credit', 'paid', 'reminders'],
	TdsDeduction: ['source'],
	WalletEntry: ['from'],
};

const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional']);

/** The object (or array) inside a field's optional, nullable, default and pipe wrappers. */
function inner(schema: ZodNode, type: 'object' | 'array'): ZodNode | null {
	let current: ZodNode | undefined = schema;
	while (current) {
		const def: ZodNode['_zod']['def'] = current._zod.def;
		if (def.type === type) return current;
		if (WRAPPERS.has(def.type)) current = def.innerType;
		else if (def.type === 'pipe') current = def.in;
		else if (def.type === 'lazy') current = def.getter?.();
		else return null;
	}
	return null;
}

/** The contract keys a parsed value always carries, at any depth (`key`, `key.child`, `list[].child`). */
function promisedKeys(schema: ZodNode): string[] {
	const object = inner(schema, 'object');
	if (!object) {
		const element = inner(schema, 'array')?._zod.def.element;
		return element ? promisedKeys(element).map((key) => `[].${key}`) : [];
	}
	return Object.entries(object._zod.def.shape ?? {}).flatMap(([key, field]) => [
		...(field._zod.optout === 'optional' ? [] : [key]),
		...promisedKeys(field).map((child) => `${key}.${child}`),
	]);
}

/** A view of one level of a schema: its own paths, and how it names a nested object's children. */
interface Level {
	paths: Record<string, PathInfo>;
	pathType: (path: string) => string;
	timestamps: boolean;
}

const levelOf = (schema: Schema): Level => ({
	paths: schema.paths as unknown as Record<string, PathInfo>,
	pathType: (path) => schema.pathType(path),
	timestamps: Boolean(schema.get('timestamps')),
});

const mayLack = (path: PathInfo) => !path.isRequired && path.defaultValue === undefined;

function walk(model: string, level: Level, contract: ZodNode, prefix: string, found: string[]): void {
	const object = inner(contract, 'object');
	if (!object) return;
	for (const [key, field] of Object.entries(object._zod.def.shape ?? {})) {
		if (level.timestamps && (key === 'createdAt' || key === 'updatedAt')) continue;
		const path = level.paths[key];
		const nested = !path && level.pathType(key) === 'nested';
		if (!path && !nested) continue; // not stored under this name: the adapter makes it
		const children = Object.entries(level.paths).filter(([name]) => name.startsWith(`${key}.`));
		const lacking = path ? mayLack(path) : children.every(([, child]) => mayLack(child));
		const at = `${model}.${prefix}${key}`;
		if (lacking && field._zod.optin === undefined) found.push(`${at}: missing`);
		else if (lacking && field._zod.optout !== 'optional') found.push(`${at}: filled only when parsed`);

		if (path?.instance === 'Mixed' || (path?.instance === 'Array' && !path.schema)) {
			if (promisedKeys(field).length) found.push(`${at}: free-form`);
		} else if (path?.schema) {
			const list = path.instance === 'Array';
			const element = list ? inner(field, 'array')?._zod.def.element : field;
			if (element) walk(model, levelOf(path.schema), element, `${prefix}${key}${list ? '[].' : '.'}`, found);
		} else if (nested) {
			const view: Level = {
				paths: Object.fromEntries(children.map(([name, child]) => [name.slice(key.length + 1), child])),
				pathType: (name) => level.pathType(`${key}.${name}`),
				timestamps: false,
			};
			walk(model, view, field, `${prefix}${key}.`, found);
		}
	}
}

/** The contracts each model's rows are read with: its own name's, and any listed in `READ_WITH`. */
function contractsOf(model: WalkableModel): ZodNode[] {
	const own = (contracts as Record<string, unknown>)[model.modelName];
	const named = own && typeof own === 'object' && '_zod' in own && inner(node(own), 'object') ? [node(own)] : [];
	return [...named, ...(READ_WITH[model.modelName] ?? [])];
}

function findings(): { mismatches: string[]; freeForm: string[] } {
	const found: string[] = [];
	for (const model of exportedModels) {
		for (const contract of contractsOf(model)) walk(model.modelName, levelOf(model.schema), contract, '', found);
	}
	const unique = [...new Set(found)].sort();
	return {
		mismatches: unique.filter((line) => !line.endsWith(': free-form')),
		freeForm: unique.filter((line) => line.endsWith(': free-form')),
	};
}

describe('stored rows against the contracts they are read with (A-32)', () => {
	it('reads every model with a contract, or lists it as read by hand', () => {
		const unaccounted = exportedModels
			.filter((model) => contractsOf(model).length === 0 && !NOT_READ_WITH_A_CONTRACT.has(model.modelName))
			.map((model) => model.modelName);
		expect(
			unaccounted,
			'Name the contract its rows are read with in READ_WITH, or list the model in NOT_READ_WITH_A_CONTRACT',
		).toEqual([]);
		const listedButRead = exportedModels
			.filter((model) => contractsOf(model).length > 0 && NOT_READ_WITH_A_CONTRACT.has(model.modelName))
			.map((model) => model.modelName);
		expect(listedButRead).toEqual([]);
		const names = new Set(exportedModels.map((model) => model.modelName));
		expect([...NOT_READ_WITH_A_CONTRACT, ...Object.keys(READ_WITH)].filter((name) => !names.has(name))).toEqual([]);
	});

	it('finds no field a stored row may lack that its contract needs, beyond the known cases owned elsewhere', () => {
		expect(
			findings().mismatches,
			'Give the model the default its contract needs (default: null for none), map a missing value in the adapter, and write the key on old rows with a release step; or remove a fixed line from KNOWN_MISMATCHES',
		).toEqual(Object.keys(KNOWN_MISMATCHES).sort());
	});

	it('lists every free-form field whose contract expects keys inside', () => {
		const listed = Object.entries(KNOWN_FREE_FORM).flatMap(([model, fields]) =>
			fields.map((field) => `${model}.${field}: free-form`),
		);
		expect(
			findings().freeForm,
			'Store a structured field with a typed sub-schema, or map its keys in the adapter and list it in KNOWN_FREE_FORM',
		).toEqual(listed.sort());
	});

	it('would have caught A-32: a picture version the model lets a row lack and the contract promises', () => {
		const level = (paths: Record<string, PathInfo>): Level => ({
			paths,
			pathType: () => 'real',
			timestamps: false,
		});
		const media = {
			instance: 'Embedded',
			schema: models.ProductVariantModel.schema.path('media').schema,
		} as PathInfo;
		const found: string[] = [];
		walk('ProductVariant', level({ media }), node(contracts.ProductVariant), '', found);
		expect(found).toEqual([]);

		const before = {
			instance: 'Embedded',
			schema: {
				paths: {
					primaryAssetId: { instance: 'String', defaultValue: null },
					primaryVersionId: { instance: 'String' },
				},
				pathType: () => 'real',
				get: () => undefined,
			},
		} as unknown as PathInfo;
		walk('ProductVariant', level({ media: before }), node(contracts.ProductVariant), '', found);
		expect(found).toEqual(['ProductVariant.media.primaryVersionId: filled only when parsed']);
	});
});
