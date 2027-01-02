import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as contracts from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	COPIED_VALUES,
	COPIES_OUTSIDE,
	type CopiedValue,
	copyWords,
	looksCopied,
	movesAfterwards,
	OWN_VALUES,
} from '../scripts/catalogue/copied-values';
import { compileFields, exportedModels } from '../scripts/catalogue/models';
import * as models from '../src/models/index';

/**
 * No copied value without a word on how it follows its source (owner, 19 and 31 Dec 2026). The walk reads every field a
 * collection stores, from its model and from the contract its rows are read with (a loose model stores the whole
 * contract value), and stops at each one whose name looks copied and that is in neither list of `copied-values.ts`.
 */

const REPOSITORY = resolve(process.cwd(), '../..');

/** The part of a zod 4 schema the walk reads. */
interface ZodNode {
	_zod: {
		def: {
			type: string;
			shape?: Record<string, ZodNode>;
			innerType?: ZodNode;
			in?: ZodNode;
			element?: ZodNode;
			valueType?: ZodNode;
			getter?: () => ZodNode;
			options?: ZodNode[];
			left?: ZodNode;
			right?: ZodNode;
		};
	};
}

/** Models whose rows are read with a contract of another name. */
const READ_WITH: Readonly<Record<string, string>> = {
	BankMatchRule: 'MatchRule',
	CashSetting: 'CashSettings',
	GiftCardSetting: 'GiftCardSettings',
	GstReturn: 'GstReturnFiling',
	InsightChart: 'InsightSavedChart',
	InsightSetting: 'InsightSettings',
	InventoryLedger: 'InventoryLedgerEntry',
	Language: 'LanguageRecord',
	LedgerSetting: 'MoneyLanding',
	LegalPageRevision: 'LegalPage',
	LocationVersion: 'Location',
	MediaRole: 'MediaRoleDefinition',
	MediaShareLink: 'ShareLink',
	PageLayoutRevision: 'PageLayout',
	Payment: 'OrderPayment',
	PaymentMethod: 'PaymentMethodNode',
	PayrollAttendance: 'Attendance',
	PayrollRules: 'PayrollRulesVersion',
	PromotionalSmsHours: 'PromotionalSmsHoursRule',
	PurchaseInvoice: 'PurchaseEntry',
};

const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional']);
const DEEPEST = 8;

/** Every path a value of this contract can hold, lists and records without a mark of their own. */
function contractPaths(schema: ZodNode | undefined, prefix: string, found: Set<string>): void {
	const def = schema?._zod.def;
	if (!def || prefix.split('.').length > DEEPEST) return;
	const inside = (next: ZodNode | undefined) => contractPaths(next, prefix, found);
	if (prefix) found.add(prefix);
	if (WRAPPERS.has(def.type)) inside(def.innerType);
	else if (def.type === 'pipe') inside(def.in);
	else if (def.type === 'lazy') inside(def.getter?.());
	else if (def.type === 'array') inside(def.element);
	else if (def.type === 'record') inside(def.valueType);
	else if (def.type === 'object')
		for (const [key, field] of Object.entries(def.shape ?? {}))
			contractPaths(field, prefix ? `${prefix}.${key}` : key, found);
	else for (const option of [...(def.options ?? []), def.left, def.right]) inside(option);
}

const stored = new Map<string, Set<string>>(
	exportedModels(models as Record<string, unknown>).map(({ model }) => {
		const paths = new Set(compileFields(model.schema).map((field) => field.path.replaceAll('[]', '')));
		const contract = (contracts as Record<string, unknown>)[READ_WITH[model.modelName] ?? model.modelName];
		if (contract && typeof contract === 'object' && '_zod' in contract)
			contractPaths(contract as ZodNode, '', paths);
		return [model.collection.collectionName, paths];
	}),
);

const own = new Set(
	Object.entries(OWN_VALUES).flatMap(([collection, paths]) => paths.map((path) => `${collection}.${path}`)),
);

/** The field itself and what it lies in, narrowest first: `orders.lines.title`, `orders.lines`, `orders`. */
function placesOf(key: string): string[] {
	const parts = key.split('.');
	return parts.map((_, index) => parts.slice(0, parts.length - index).join('.'));
}

/** Whether one of the two lists says what this field is. A whole collection's line leaves out what moves afterwards. */
function isSettled(key: string): boolean {
	return placesOf(key).some(
		(place) => own.has(place) || (place in COPIED_VALUES && (place.includes('.') || !movesAfterwards(key))),
	);
}

const everyCopy: Array<[string, CopiedValue]> = [...Object.entries(COPIED_VALUES), ...Object.entries(COPIES_OUTSIDE)];

/** What a company, a registration and a location can be given ahead, for a day to come. */
const AHEAD = Object.entries({
	companyProfile: contracts.CompanyNames,
	gstRegistrations: contracts.RegistrationNames,
	locations: contracts.LocationPlace,
}).flatMap(([collection, row]) =>
	Object.keys(row.shape)
		.filter((field) => !(field in contracts.DetailRow.shape))
		.map((field) => `${collection}.${field}`),
);

describe('every copied value says how it follows its source', () => {
	it('leaves out no field whose name looks copied', () => {
		const unsaid = [...stored]
			.flatMap(([collection, paths]) => [...paths].map((path) => `${collection}.${path}`))
			.filter((key) => looksCopied(key) && !isSettled(key))
			.sort();
		expect(
			unsaid,
			'say in scripts/catalogue/copied-values.ts how each follows its source, or that it is its own value',
		).toEqual([]);
	});

	it('names only fields that are stored', () => {
		const known = (key: string) => {
			const [collection = '', ...path] = key.split('.');
			const paths = stored.get(collection);
			return !!paths && (path.length === 0 || paths.has(path.join('.')));
		};
		expect([...Object.keys(COPIED_VALUES), ...own].filter((key) => !known(key))).toEqual([]);
	});

	it('says one thing about a field, not two', () => {
		expect(Object.keys(COPIED_VALUES).filter((key) => own.has(key))).toEqual([]);
	});

	it('names a file that is there, and for a refresh the call in it that asks for one', () => {
		const wrong = everyCopy.flatMap(([key, copy]) => {
			const file = resolve(REPOSITORY, copy.by);
			if (!existsSync(file)) return [`${key}: no ${copy.by}`];
			if (copy.follows !== 'queue') return [];
			return copy.asks && readFileSync(file, 'utf8').includes(copy.asks)
				? []
				: [`${key}: ${copy.by} never calls ${copy.asks}`];
		});
		expect(wrong).toEqual([]);
	});

	it('follows on its day too, where its source can be given ahead', () => {
		expect(AHEAD).toContain('locations.name');
		const ahead = (from: string) => from.split(', ').some((source) => AHEAD.includes(source));
		const wrong = everyCopy.flatMap(([key, copy]) => {
			const needed = copy.follows !== 'asIssued' && ahead(copy.from);
			if (!copy.onItsDay) return needed ? [`${key}: nothing carries ${copy.from} over on its day`] : [];
			return needed && existsSync(resolve(REPOSITORY, copy.onItsDay)) ? [] : [`${key}: ${copy.onItsDay}`];
		});
		expect(wrong).toEqual([]);
	});

	it('names the file that writes the copy', () => {
		const never = Object.entries(COPIED_VALUES).filter(([key, copy]) => {
			const name = key.split('.').slice(1).at(-1);
			if (!name || copy.follows === 'queue' || copy.follows === 'open') return false;
			return !new RegExp(`\\b${name}\\b`).test(readFileSync(resolve(REPOSITORY, copy.by), 'utf8'));
		});
		expect(never.map(([key, copy]) => `${key}: ${copy.by} never names it`)).toEqual([]);
	});

	it('says what is wrong with each one nothing carries a change to yet', () => {
		expect(everyCopy.filter(([, copy]) => (copy.follows === 'open') !== !!copy.note).map(([key]) => key)).toEqual(
			[],
		);
	});
});

describe('names that look copied', () => {
	it.each([
		['orders.lines.title', true],
		['orders.buyer.gstin', true],
		['taxInvoices.buyer.legalName', true],
		['creditNotes.originalInvoiceNumber', true],
		['giftCards.leftINR', true],
		['customerWallets.balancePaise', true],
		['coupons.usedCount', true],
		['expenseBills.paidINR', true],
		['categories.name', false],
		['taxInvoices.number', false],
		['categories.name.en', false],
		['paymentVouchers.paidFromLedgerId', false],
		['products.slug', false],
	])('%s: %s', (key, copied) => {
		expect(looksCopied(key)).toBe(copied);
	});

	it('tells an amount that moves from a name kept as issued', () => {
		expect(movesAfterwards('creditNotes.paidINR')).toBe(true);
		expect(movesAfterwards('creditNotes.buyerName')).toBe(false);
	});
});

describe('the words beside a field', () => {
	it('says where a field is copied from, and how it follows', () => {
		expect(copyWords('commissionEntries', 'paidMonth')).toEqual([
			'copied from payrollRuns.month, saved with its source',
		]);
		expect(copyWords('orders', 'zone')).toEqual(['copied from priceZones.name, kept as it was that day']);
	});

	it('names what lies inside a field without a fixed shape', () => {
		expect(copyWords('orders', 'lines')).toContain('title copied from products.title, kept as it was that day');
	});

	it('reads a list’s own path without its brackets', () => {
		expect(copyWords('cashSheets', 'settlement.staffName')).toHaveLength(1);
		expect(copyWords('expenseBills', 'paymentVouchers[]')).toHaveLength(1);
	});

	it('says it of a whole collection, and nothing of a value of its own', () => {
		expect(copyWords('taxInvoices', '')).toHaveLength(1);
		expect(copyWords('customers', 'displayName')).toEqual([]);
	});
});
