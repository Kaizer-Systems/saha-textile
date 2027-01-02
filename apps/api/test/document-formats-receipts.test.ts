import { DEFAULT_DOCUMENT_NUMBERING } from '@saha-textile/contracts';
import { seedDocumentFormats, starterTemplates } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { DEFAULT_SHIPPING_SETTINGS } from '../src/shipping/shipping-admin.service';

/**
 * What the format service reads for a receipt (numbering review N4, N7): the paper its number was issued on and the
 * India day of issue, the country it is judged against, and the year each sample number is shown in.
 */

interface Options {
	issued?: { series: string; issuedAt: string; holder: { type: string; id: string } | null }[];
	register?: boolean;
	country?: string | null;
	gstYears?: boolean;
	booksStart?: number;
	numbering?: unknown;
}

/** The newest version of a rule set the app ships with. */
const entriesOf = (code: string) => {
	const content = starterTemplates('2026-12-01T00:00:00.000Z')
		.find((template) => template.code === code)
		?.versions.at(-1)?.content;
	return content?.kind === 'taxRules' ? content.entries : [];
};

function setup(options: Options = {}) {
	const asked = vi.fn(async () => options.issued ?? []);
	const formats = seedDocumentFormats();
	const service = new DocumentFormatsService(
		{ list: async () => formats } as never,
		{ get: async () => options.numbering ?? DEFAULT_DOCUMENT_NUMBERING } as never,
		{} as never,
		null,
		null,
		null,
		null,
		null,
		options.booksStart
			? ({ getProfile: async () => ({ financialYearStartMonth: options.booksStart }) } as never)
			: null,
		null,
		null,
		options.gstYears ? ({ ruleSetEntries: async (code: string) => entriesOf(code) } as never) : null,
		options.register === false ? null : ({ findIssued: asked } as never),
		options.country === undefined
			? null
			: ({
					getSettings: async () =>
						options.country ? { ...DEFAULT_SHIPPING_SETTINGS, homeCountry: options.country } : null,
				} as never),
	);
	return { service, asked };
}

afterEach(() => {
	vi.useRealTimers();
});

describe('the paper a receipt’s number was issued on (N4)', () => {
	const line = (series: string, id: string | null, issuedAt = '2026-11-30T19:00:00.000Z') => ({
		series,
		issuedAt,
		holder: id ? { type: 'payment', id } : null,
	});

	it('reads the register for both kinds of receipt, with the India day it was issued on', async () => {
		const { service, asked } = setup({ issued: [line('receipt', 'pay_1')] });
		// 19:00 UTC on 30 November is already 1 December in India.
		expect(await service.issuedReceipt('RV/26-27/000001')).toEqual({ paper: 'receipt', issuedOn: '2026-12-01' });
		expect(asked).toHaveBeenCalledWith(['receipt', 'moneyReceipt'], 'RV/26-27/000001');
	});

	it('takes the record’s own line when the number was copied onto several, else the first', async () => {
		const issued = [line('receipt', null), line('moneyReceipt', 'pay_2', '2026-11-20T05:00:00.000Z')];
		const { service } = setup({ issued });
		expect(await service.issuedReceipt('RV/26-27/000001', 'pay_2')).toEqual({
			paper: 'moneyReceipt',
			issuedOn: '2026-11-20',
		});
		expect((await service.issuedReceipt('RV/26-27/000001', 'pay_9'))?.paper).toBe('receipt');
	});

	it('gives the moment a paper got its number, for what was known when it was made', async () => {
		const { service, asked } = setup({ issued: [line('journal', 'jv_1')] });
		expect(await service.issuedAt(['journal'], 'JV/1', 'jv_1')).toBe('2026-11-30T19:00:00.000Z');
		expect(asked).toHaveBeenCalledWith(['journal'], 'JV/1');
		expect(await setup().service.issuedAt(['journal'], 'JV/1', 'jv_1')).toBeNull();
		expect(await setup().service.issuedAt(['journal'], null, 'jv_1')).toBeNull();
	});

	it('has no answer without a number, a register or a line', async () => {
		expect(await setup().service.issuedReceipt(null)).toBeNull();
		expect(await setup({ register: false }).service.issuedReceipt('RV/26-27/000001')).toBeNull();
		expect(await setup().service.issuedReceipt('RV/26-27/000001')).toBeNull();
	});
});

describe('the company’s own country', () => {
	it('is the one in Settings › Shipping, the shop’s default until those are saved', async () => {
		expect(await setup({ country: 'BD' }).service.homeCountry()).toBe('BD');
		expect(await setup({ country: null }).service.homeCountry()).toBe(DEFAULT_SHIPPING_SETTINGS.homeCountry);
	});
});

describe('the year a sample number is shown in', () => {
	const samples = async (options: Options) => {
		vi.useFakeTimers({ now: new Date('2026-12-26T06:00:00.000Z'), toFake: ['Date'] });
		const documents = (await setup(options).service.view()).groups.flatMap((group) => group.documents);
		return (doc: string) => documents.find((row) => row.doc === doc)?.numberExample;
	};

	it('is GST’s financial year on a GST paper and the company’s books year on the others', async () => {
		// Books that start in January are in 2026 while GST is in 2026-27.
		const sample = await samples({ gstYears: true, booksStart: 1 });
		expect(sample('taxInvoice')).toContain('/26-27/');
		expect(sample('purchaseOrder')).not.toContain('/26-27/');
	});

	it('is the books year on an order number that counts through the year', async () => {
		const order = { kind: 'financialYearSequence', prefix: 'ST', separator: '/', digits: 6 };
		const sample = await samples({
			gstYears: true,
			booksStart: 1,
			numbering: { ...DEFAULT_DOCUMENT_NUMBERING, order },
		});
		// A packing slip prints its order's number: an order is no GST paper.
		expect(sample('packingSlip')).toMatch(/^ST\/26\/000001/);
	});

	it('is the books year on every paper while no GST year is in force', async () => {
		const sample = await samples({ booksStart: 1 });
		expect(sample('taxInvoice')).not.toContain('/26-27/');
	});
});
