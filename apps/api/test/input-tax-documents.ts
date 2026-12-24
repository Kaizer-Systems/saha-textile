import { InputTaxDocuments } from '../src/gst/input-tax-documents';

/** What a test's books hold that booked input tax; each list left out is empty. */
export interface TestInputTax {
	/** The GSTIN's locations, as `GstLocations.under` gives them. */
	places: unknown;
	/** The GSTIN's registration; left out, a West Bengal one of the id asked. */
	registration?: (id: string) => unknown;
	entries?: { postedBetween: (from: string, to: string) => Promise<unknown[]> };
	expenseBills?: { list: (query: { status: 'posted'; from: string; to: string }) => Promise<unknown[]> };
	transfers?: { branchInvoicesTo: (gstin: string, from: string, to: string) => Promise<unknown[]> };
	feeInvoices?: unknown[];
	payouts?: { kind: string }[];
	petty?: { id: string; date: string }[];
	/** The petty expenses whose entry was reversed since. */
	pettyReversed?: string[];
	/** Standing vouchers of the providers' charges. */
	charges?: { date: string; source: { type: string } | null }[];
	methods?: unknown[];
	/** The payment disputes, by id, for the gateway a fee belongs to. */
	disputes?: { id: string; gateway: string }[];
	chart?: unknown;
	/** Our bank's charge on money from abroad, GST included, by the order payment. */
	abroad?: Record<string, number>;
}

/** The one list of input tax documents, as the API builds it, over a test's books. */
export const inputTaxDocuments = (books: TestInputTax): InputTaxDocuments =>
	new InputTaxDocuments(
		{
			getRegistration: async (id: string) =>
				books.registration
					? books.registration(id)
					: { id, gstin: '19ABCDE1234F1Z5', legalName: 'Kolkata Weaves', terms: [] },
		} as never,
		books.places as never,
		(books.entries ?? { postedBetween: async () => [] }) as never,
		{ get: async () => null, ...(books.expenseBills ?? { list: async () => [] }) } as never,
		(books.transfers ?? { branchInvoicesTo: async () => [] }) as never,
		{
			feeInvoices: async () => books.feeInvoices ?? [],
			list: async ({ kind, page }: { kind: string; page: number }) => {
				const items = (books.payouts ?? []).filter((payout) => payout.kind === kind);
				return { items: page === 1 ? items : [], total: items.length };
			},
		} as never,
		{
			listPetty: async ({ from, to, page }: { from: string; to: string; page: number }) => {
				const items = (books.petty ?? []).filter(({ date }) => date >= from && date <= to);
				return { items: page === 1 ? items : [], total: items.length };
			},
		} as never,
		{
			vouchersOfSource: async (_type: string, id: string) => [
				{ reversedById: books.pettyReversed?.includes(id) ? 'jv_back' : null, reversalOfId: null },
			],
			standingFrom: async (types: readonly string[], from: string, to: string) =>
				(books.charges ?? []).filter(
					({ date, source }) => date >= from && date <= to && types.includes(source?.type ?? ''),
				),
			chart: async () => books.chart,
		} as never,
		{ list: async () => books.methods ?? [] } as never,
		{ get: async (id: string) => books.disputes?.find((one) => one.id === id) ?? null } as never,
		{
			findById: async (id: string) =>
				books.abroad?.[id] === undefined ? null : { id, abroad: { ourChargesINR: books.abroad[id] } },
		} as never,
	);
