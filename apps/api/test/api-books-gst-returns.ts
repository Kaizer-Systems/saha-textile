import type { GstReturnDraft, TaxInvoice } from '@saha-textile/contracts';
import {
	coveredMonths,
	DUE_DATES_V2,
	GST_LAW_V3,
	GST_RETURN_RULES,
	HSN_RATES,
	LAW_YEARS,
	takenByReturn,
	type CashRepository,
	type GstReturnDraftRepository,
	type PapersOfReturn,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { GstAnnualService } from '../src/gst/gst-annual.service';
import { GstReturnTurns } from '../src/gst/gst-return-turns';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { GstSchemesService } from '../src/gst/gst-schemes.service';
import type { Gstr3bBooks } from '../src/gst/gstr3b-inputs';
import type { IssuedPapers } from '../src/gst/issued-papers';
import { PaperMonths } from '../src/gst/paper-months';

/**
 * One GSTIN's books with its returns: the returns, the schemes, the annual service, the closing turns and the paper
 * months run for real over the papers given; the stores are in memory, or a test's own on a real database. No purchase,
 * no reverse charge, no 2B.
 */

export const GSTIN = '19AAACQ1234A1Z5';
export const BUYER = '19AABCG1234A1ZA';
export const accountant = { userId: 'adm_acc', permissions: ['accounts.post', 'gst_return.approve'] } as never;
const NONE = { igst: 0, cgst: 0, sgst: 0 };

export const paper = (number: string, date: string, taxableINR: number, over: Record<string, unknown> = {}) => {
	const half = taxableINR * 0.025;
	return {
		id: number,
		number,
		date,
		gstRegistrationId: 'reg',
		gstin: GSTIN,
		locationId: 'loc',
		orderId: `ord_${number}`,
		orderNumber: `ST-${number}`,
		shipmentId: null,
		seller: { name: 'K.R. Marketing', gstin: GSTIN, address: '', stateCode: '19' },
		buyer: { name: 'Ghosh Stores', gstin: BUYER, address: '', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				lineId: 'a',
				sku: 'S',
				title: 'Saree',
				hsn: '50071090',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: taxableINR * 1.05,
				ratePercent: 5,
				taxableINR,
				cgstINR: half,
				sgstINR: half,
				igstINR: 0,
				totalINR: taxableINR * 1.05,
			},
		],
		shippingINR: 0,
		taxableINR,
		cgstINR: half,
		sgstINR: half,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: taxableINR * 1.05,
		ratesPendingCa: true,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: `${date}T06:00:00.000Z`,
		...over,
	} as unknown as TaxInvoice;
};
/** GSTR-3B's figures of a month with no purchase, no reverse charge and no GSTR-2B. */
const NO_PURCHASES: Gstr3bBooks = {
	selfInvoices: [],
	twoBImported: false,
	itc2b: NONE,
	acceptedNotInBooks: 0,
	reversedInBooks: NONE,
	rule37: NONE,
	reclaimed: NONE,
	credit: [],
	waiting: [],
};

const terms = (scheme: 'monthly' | 'qrmp') => ({
	from: '2026-04-01',
	kind: 'regular',
	scheme,
	compositionRatePercent: null,
	lastYearTurnoverINR: 0,
	eInvoice: false,
	eInvoiceThirtyDays: false,
	annualReturn: true,
	reconciliationStatement: false,
	hsnDigits: 6,
});

/** As the store reads a return's papers: by the month a paper carries, else by its own day. */
function papersIn(paper: TaxInvoice, from: string, to: string, of?: PapersOfReturn): boolean {
	const byDay = paper.date >= from && paper.date <= to;
	if (!of) return byDay;
	const span = { from, to, months: of.months };
	if (of.take !== 'moved') return takenByReturn(paper.date, paper[of.take], span);
	const carried = [paper.reportedIn, paper.taxIn].filter((month) => month !== undefined);
	return carried.length > 0 && (byDay || carried.some((month) => of.months.includes(month)));
}

/** The stores a paper and a return share. */
export interface GstReturnStores {
	drafts: Pick<GstReturnDraftRepository, 'get' | 'find' | 'listForRegistration' | 'save'>;
	invoices: Pick<TaxInvoiceRepository, 'get' | 'listForGstin' | 'insert'>;
	cash: Pick<CashRepository, 'takeTurns' | 'turnsTaken'>;
	transactions: TransactionManagerPort;
}

const papersOf = (papers: TaxInvoice[]): GstReturnStores['invoices'] => ({
	listForGstin: async (_gstin, from, to, of) => papers.filter((one) => papersIn(one, from, to, of)),
	get: async (id) => papers.find((one) => one.id === id) ?? null,
	insert: async (one) => void papers.push(one),
});

/** The stores in memory. `meanwhile`: something done by somebody else just before the next transaction starts, once. */
function storesInMemory(invoices: TaxInvoice[]) {
	const kept = new Map<string, GstReturnDraft>();
	const taken = new Map<string, number>();
	let other: (() => Promise<unknown>) | null = null;
	const stores: GstReturnStores = {
		drafts: {
			get: async (id) => kept.get(id) ?? null,
			find: async (_registration, returnType, month) =>
				[...kept.values()].find((d) => d.returnType === returnType && d.month === month) ?? null,
			listForRegistration: async () => [...kept.values()],
			save: async (next, expected) => {
				const saved = { ...next, version: expected === null ? 0 : expected + 1 };
				kept.set(next.id, saved);
				return saved;
			},
		},
		invoices: papersOf(invoices),
		cash: {
			takeTurns: async (turns) => {
				for (const turn of turns) taken.set(turn, (taken.get(turn) ?? 0) + 1);
			},
			turnsTaken: async (turn) => taken.get(turn) ?? 0,
		},
		transactions: {
			withTransaction: async (work) => {
				const first = other;
				other = null;
				await first?.();
				return work({});
			},
		},
	};
	const meanwhile = (work: () => Promise<unknown>) => {
		other = work;
	};
	return { stores, kept, meanwhile };
}

/** One GSTIN's books with its returns, all worked out by the real services over the papers given. */
export function gstReturnBooks(
	scheme: 'monthly' | 'qrmp',
	{
		invoices,
		notes = [],
		since = {},
		stores: given,
		numbers = null,
	}: {
		invoices: TaxInvoice[];
		notes?: TaxInvoice[];
		/** The GSTIN's terms, over a regular one's. */
		since?: object;
		/** Another copy's own, on a real database. */
		stores?: GstReturnStores;
		/** The register of issued numbers, for table 13; without it a return lists no documents. */
		numbers?: Pick<IssuedPapers, 'between'> | null;
	},
) {
	const { stores: inMemory, kept, meanwhile } = storesInMemory(invoices);
	const { drafts, invoices: papers, cash, transactions } = given ?? inMemory;
	const turns = new GstReturnTurns(cash, transactions);
	const registration = {
		id: 'reg',
		gstin: GSTIN,
		stateCode: '19',
		legalName: 'K.R. Marketing',
		terms: [{ ...terms(scheme), ...since }],
	};
	const filings: {
		gstRegistrationId: string;
		returnType: string;
		month: string;
		months: string[];
		filedOn: string;
		arn: string;
	}[] = [];
	const books = {
		getRegistration: async (id: string) => (id === 'reg' ? registration : null),
		getProfile: async () => null,
	};
	const templates = {
		ruleSetEntries: async (code: string) =>
			code === 'RS-YEARS'
				? [...LAW_YEARS.entries]
				: code === 'RS-GST'
					? [...GST_LAW_V3.entries]
					: code === 'RS-HSN-RATES'
						? [...HSN_RATES.entries]
						: code === 'RS-GST-RETURNS'
							? [...GST_RETURN_RULES.entries]
							: [...DUE_DATES_V2.entries],
	};
	const inputs = {
		collect: async () => NO_PURCHASES,
		reversedFor: async () => NONE,
		creditTaken: async () => new Map<string, number>(),
	};
	const none = { list: async () => [], issuedForGstin: async () => [], postedBetween: async () => [] };
	const schemes = new GstSchemesService(
		{ listRegistrations: async () => [registration] } as never,
		papers as never,
		drafts as never,
		{ list: async () => filings } as never,
		none as never,
		none as never,
		inputs as never,
		none as never,
		{} as never,
		templates as never,
	);
	const returns = new GstReturnsService(
		drafts as never,
		{ list: async () => filings } as never,
		books as never,
		papers as never,
		papersOf(notes) as never,
		papersOf([]) as never,
		templates as never,
		{ findById: async () => null } as never,
		inputs as never,
		schemes,
		{ branchInvoicesFrom: async () => [] } as never,
		{ forFirst: async () => ({ carriedIn: undefined, toReclaim: undefined, opening: null }) } as never,
		null,
		numbers,
		null,
		turns,
	);
	const paperMonths = new PaperMonths(
		turns,
		books as never,
		{ list: async () => filings } as never,
		drafts as never,
		templates as never,
	);
	const annual = new GstAnnualService(
		returns,
		inputs as never,
		books as never,
		drafts as never,
		{ list: async () => filings } as never,
		{ get: async () => null } as never,
		none as never,
		templates as never,
	);
	const prepare = (returnType: string, month: string, pmt06Method = 'self_assessment', today = '2027-01-20') =>
		returns.prepare(
			{ gstRegistrationId: 'reg', returnType, month, adjustments: [], pmt06Method } as never,
			accountant,
			new Date(`${today}T06:00:00.000Z`),
		);
	const file = (returnType: string, month: string, filedOn = '2027-01-20') => {
		const months = coveredMonths(returnType, month, scheme);
		filings.push({ gstRegistrationId: 'reg', returnType, month, months, filedOn, arn: 'AA1912261234567' });
	};
	return {
		returns,
		paperMonths,
		meanwhile,
		/** Checked and approved here, on a day. */
		approved: async (draft: GstReturnDraft, on: string) => {
			const at = new Date(`${on}T06:00:00.000Z`);
			const checked = await returns.step(
				draft.id,
				{ to: 'checked', version: draft.version } as never,
				accountant,
				at,
			);
			return returns.step(draft.id, { to: 'approved', version: checked.version } as never, accountant, at);
		},
		/** A sale's paper of `paper.date` entered on `today`, with the months the GSTIN's returns give it. */
		enter: async (late: TaxInvoice, today: string) => {
			const at = new Date(`${today}T06:00:00.000Z`);
			return transactions.withTransaction(async (context) => {
				const months = await paperMonths.monthsFor('reg', late.date, context, at);
				const entered: TaxInvoice = { ...late, ...months, createdAt: at.toISOString() };
				await papers.insert(entered, context);
				return entered;
			});
		},
		prepare,
		file,
		/** Prepared here and filed on the portal. */
		filed: async (returnType: string, month: string, on = '2027-01-20') => {
			const draft = await prepare(returnType, month, undefined, on);
			file(returnType, month, on);
			return draft;
		},
		/** The deposit of a PMT-06, paid with its challan. */
		paid: async (month: string) => {
			const draft = await prepare('PMT-06', month);
			kept.set(draft.id, { ...draft, challanVoucherId: `jv_${month}` });
			return draft;
		},
		keep: (draft: GstReturnDraft) => kept.set(draft.id, draft),
		year: async () => annual.view({ gstRegistrationId: 'reg', year: '2026-27' } as never),
	};
}
