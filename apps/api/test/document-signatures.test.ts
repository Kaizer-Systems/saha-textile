import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type {
	DocumentBlock,
	DocumentFormat,
	DocumentKind,
	DocumentSignature,
	PayrollRow,
} from '@saha-textile/contracts';
import { ourBlocks, seedDocumentFormats } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DocumentFormatsController } from '../src/documents/document-formats.controller';
import { DocumentFormatsService, keepSignatures } from '../src/documents/document-formats.service';
import { documentHtml, type RenderBrand } from '../src/documents/document-html';
import type { DocumentData } from '../src/documents/document-data';
import { DocumentSignaturesService, signatureKey } from '../src/documents/document-signatures.service';
import { taxRows } from '../src/documents/payslip-print';
import { previewDocument } from '../src/documents/document-previews';

/**
 * Payroll documents brief, revisions 4–6 (approved 2 Dec 2026): the heading's phone and email (PD5), the letter's own
 * words and date (PD3), the payslip's tax rows (PD2), and signatures on every document (PD6): the switch, the
 * computer-made line, the stamped image at its size, saved signatures, who may change them, and the audit log.
 */

const block = (type: string, fields: string[], extra: Partial<DocumentBlock> = {}): DocumentBlock =>
	({
		id: extra.id ?? type,
		type,
		hidden: false,
		fields,
		heading: '',
		text: '',
		sizes: {},
		...extra,
	}) as DocumentBlock;
const BRAND = { logoSrc: null, themeColor: null, fontFaces: '' };
const data = (patch: Partial<DocumentData> = {}): DocumentData =>
	({
		doc: 'taxInvoice',
		title: 'Tax invoice',
		number: 'TI/1',
		date: '1 Dec 2026',
		seller: {
			name: 'K.R. Marketing',
			lines: ['Barasat'],
			phone: '+91 98366 63137',
			email: 'wecare@sahatextile.com',
		},
		values: {},
		parties: {},
		...patch,
	}) as DocumentData;
/** The page's body only: the head's styles name every class. */
const html = (
	blocks: DocumentBlock[],
	d = data(),
	brand: RenderBrand = BRAND,
	options = {},
	paper: 'a4' | 'roll80' = 'a4',
) => {
	const page = documentHtml({ name: 'Ours', paper, blocks }, d, brand, options);
	return page.slice(page.indexOf('<body'));
};

describe('the heading’s phone and email (PD5)', () => {
	it('prints the shop’s, the format’s own, or a payroll document’s accounts@ address, each as ticked', () => {
		expect(html([block('brand', ['logo', 'seller', 'phone', 'email'])])).toContain(
			'<div>+91 98366 63137 · wecare@sahatextile.com</div>',
		);
		expect(html([block('brand', ['logo', 'shop', 'phone', 'email'])], data({ doc: 'payslip' }))).toContain(
			'<div>+91 98366 63137 · accounts@sahatextile.com</div>',
		);
		const own = block('brand', ['seller', 'phone', 'email'], {
			contactPhone: '033 1234',
			contactEmail: 'hr@x.test',
		});
		expect(html([own])).toContain('<div>033 1234 · hr@x.test</div>');
		expect(html([block('brand', ['seller', 'email'])])).toContain('<div>wecare@sahatextile.com</div>');
		// Untick both and the line goes.
		expect(html([block('brand', ['seller'])])).not.toContain('wecare@');
		// A shop with no email: a payroll document has none to start from either.
		const bare = data({ doc: 'payslip', seller: { name: 'K.R. Marketing', lines: [] } });
		expect(html([block('brand', ['shop', 'phone', 'email'])], bare)).not.toContain('accounts@');
		// Only the logo and the contact line: the line prints on its own.
		expect(html([block('brand', ['logo', 'phone'])])).toContain(
			'<div class="dz-seller"><div>+91 98366 63137</div></div>',
		);
		expect(html([block('brand', ['logo'])])).not.toContain('dz-seller');
	});
});

describe('the revision letter’s date, words and closing (PD3)', () => {
	const letter = data({
		doc: 'revisionLetter',
		title: 'Salary revision',
		number: '',
		date: '2 Apr 2027',
		values: { effectiveFrom: '1 Apr 2027', effectiveFromLong: '1 April 2027', employeeName: 'Bablu Mondal' },
	});
	const words = block('letter', [], {
		text: 'Dear {name},\n\nFrom {date}, as below.\nThank you.',
		heading: 'With best wishes,',
	});

	it('says when the new pay starts, and its own date only when ticked', () => {
		expect(html([block('title', ['effectiveFrom', 'letterDate'])], letter)).toContain(
			'<div class="dz-number">With effect from 1 Apr 2027</div><div class="dz-date">2 Apr 2027</div>',
		);
		expect(html([block('title', ['effectiveFrom'])], letter)).toContain('<div class="dz-date"></div>');
		// Another document's title keeps its number and date.
		expect(html([block('title', [])])).toContain(
			'<div class="dz-number">TI/1</div><div class="dz-date">1 Dec 2026</div>',
		);
	});

	it('fills in the name and the date, one paragraph per blank line, with the closing above the signature', () => {
		const page = html([words, block('signature', ['signatory', 'computerMade'])], letter);
		expect(page).toContain(
			'<section class="dz-letter"><p>Dear Bablu Mondal,</p><p>From 1 April 2027, as below.<br>Thank you.</p></section>',
		);
		expect(page).toMatch(/<p class="dz-closing">With best wishes,<\/p><section class="dz-signature"/);
		// Without the long date, the short one; without words, nothing.
		const short = data({ doc: 'revisionLetter', values: { effectiveFrom: '1 Apr 2027' } });
		expect(html([block('letter', [], { text: '{name} from {date}' })], short)).toContain('<p>from 1 Apr 2027</p>');
		expect(html([block('letter', [])], letter)).not.toContain('dz-letter');
		expect(html([block('letter', [], { text: '{nothing}' })], data({ values: {} }))).toContain('<p>{nothing}</p>');
	});
});

describe('the signature block on every document (PD6)', () => {
	it('stamps the image on a signed format at its size, with the signatory under the line', () => {
		const signed = block('signature', ['declaration', 'signature', 'computerMade'], {
			signatoryName: 'Moulik Patra',
			signatoryTitle: 'Proprietor',
			signatureSize: 'large',
		});
		const page = html([signed], data({ signatures: { declaration: 'Certified true.' } }), {
			...BRAND,
			signatureSrc: 'data:image/png;base64,AA',
		});
		expect(page).toContain(
			'<b>For K.R. Marketing</b><img class="dz-sig-img" src="data:image/png;base64,AA" alt="Signature" style="width:54.0mm;height:18.0mm">',
		);
		expect(page).toContain('<span class="dz-sign-who">Moulik Patra · Proprietor</span>');
		expect(page).toContain('<p class="dz-declaration">Certified true.</p>');
		// Signed, so the computer-made line never prints, and the foot has no sentence of its own.
		expect(page).not.toContain('computer-generated');
	});

	it('leaves a blank line to sign by hand without an image, four-fifths the size on the till roll', () => {
		const page = html([block('signature', ['signatory'])], data({ doc: 'payslip' }), BRAND, {}, 'roll80');
		expect(page).toContain('<div class="dz-sig-space" style="width:36.0mm;height:12.0mm"></div>');
		expect(page).not.toContain('dz-sign-who');
		expect(page).not.toContain('For K.R. Marketing');
	});

	it('outlines the chosen block’s box with its size in the builder', () => {
		const chosen = html(
			[block('signature', ['signatory'], { id: 'sign-1', signatureSize: 'small' })],
			data(),
			BRAND,
			{ outline: 'sign-1' },
		);
		expect(chosen).toContain(
			'<div class="dz-sig-outline" data-size="36 × 12 mm"><div class="dz-sig-space" style="width:36.0mm;height:12.0mm">Signature goes here</div></div>',
		);
		expect(chosen).toContain('data-block="sign-1"');
		expect(html([block('signature', ['signatory'])], data(), BRAND, { outline: 'other' })).not.toContain(
			'dz-sig-outline',
		);
	});

	it('prints the computer-made line, in the format’s words or ours, when the format isn’t signed', () => {
		expect(html([block('signature', ['computerMade'])], data({ doc: 'returnNote' }))).toContain(
			'<p class="dz-declaration">This is a computer-generated document and needs no signature.</p>',
		);
		expect(
			html(
				[block('signature', ['packedBy', 'computerMade'])],
				data({ doc: 'packingSlip', signatures: { packedBy: 'Rina' } }),
			),
		).toContain(
			'<p class="dz-declaration">This is a computer-generated document.</p><div class="dz-signs"><div class="dz-sign"><b>Rina</b>',
		);
		const own = block('signature', ['computerMade'], { computerMadeText: 'Made by our billing system.' });
		expect(html([own])).toContain('<p class="dz-declaration">Made by our billing system.</p>');
		// Unticked, with nothing else to show: the block prints nothing.
		expect(html([block('signature', [])])).not.toContain('dz-signature');
		// A hand line nobody is named for prints an empty name above it.
		expect(html([block('signature', ['approvedBy'])], data({ doc: 'stockAdjustment' }))).toContain(
			'<b></b><div class="dz-sign-line"></div><span>Approved by</span>',
		);
	});
});

describe('a pay table’s row ticks and column names', () => {
	it('shows a row only when ticked, gives way to the nil line, and names a column for this document', () => {
		const table = {
			columns: { value: 'Amount' },
			rows: [
				{ cells: { label: 'Salary', value: '₹1' }, field: 'taxYearSalary' },
				{ cells: { label: 'Tax', value: '₹0' }, field: 'taxForYear', hideWith: 'taxNilLine' },
				{ cells: { label: 'No income tax this year', value: '' }, field: 'taxNilLine', total: true },
				{ cells: { label: 'Plain', value: '₹2' } },
			],
		};
		const page = html(
			[block('taxWorking', ['label', 'value', 'taxForYear', 'taxNilLine'])],
			data({ doc: 'payslip', payTables: { taxWorking: table } }),
		);
		expect(page).toContain('<th class="dz-num">Amount</th>');
		expect(page).not.toContain('Salary');
		expect(page).not.toContain('>Tax<');
		expect(page).toContain('No income tax this year');
		expect(page).toContain('Plain');
		// Without the nil line ticked, the tax row stays.
		expect(
			html(
				[block('taxWorking', ['label', 'value', 'taxForYear'])],
				data({ doc: 'payslip', payTables: { taxWorking: table } }),
			),
		).toContain('>Tax<');
	});
});

describe('the payslip’s income tax rows (PD2)', () => {
	const tax = (patch: Partial<NonNullable<PayrollRow['tax']>> = {}): NonNullable<PayrollRow['tax']> => ({
		regime: 'new',
		yearSalaryPaise: 60_00_000_00,
		deductionsPaise: 75_000_00,
		taxablePaise: 59_25_000_00,
		yearTaxPaise: 15_52_980_00,
		deductedBeforePaise: 10_35_320_00,
		monthsLeft: 4,
		slabTaxPaise: 13_57_500_00,
		rebatePaise: 0,
		surchargePaise: 1_35_750_00,
		marginalReliefPaise: 0,
		cessPaise: 59_730_00,
		...patch,
	});
	const labels = (rows: ReturnType<typeof taxRows>) => rows.map((row) => row.cells['label']);

	it('names the slab tax, the surcharge and the cess for high pay, each only when not nil, on two lines at the end', () => {
		expect(labels(taxRows(tax()))).toEqual([
			'Salary for the year (paid and expected)',
			'Exemptions and deductions',
			'Taxable income',
			'Tax by the slabs',
			'Surcharge',
			'Health and education cess',
			'Tax for the year',
			'Deducted before this month',
			'Months left, this one included',
		]);
		const relief = taxRows(tax({ marginalReliefPaise: 41_000_00, rebatePaise: 100 }));
		expect(labels(relief)).toContain('Less: marginal relief');
		expect(relief.find((row) => row.field === 'taxRebate')?.cells['value']).toBe('−₹1.00');
	});

	it('says "No income tax this year" in place of a nil tax, keeping a nil deduction’s row out but a real one in', () => {
		const nil = taxRows(
			tax({
				yearTaxPaise: 0,
				deductedBeforePaise: 0,
				slabTaxPaise: 60_000_00,
				rebatePaise: 60_000_00,
				surchargePaise: 0,
				cessPaise: 0,
			}),
		);
		expect(nil.filter((row) => row.hideWith).map((row) => row.field)).toEqual([
			'taxForYear',
			'taxDeductedBefore',
			'taxMonthsLeft',
		]);
		expect(nil.at(-1)).toMatchObject({ field: 'taxNilLine', total: true });
		expect(labels(nil)).toContain('Less: rebate under section 87A');
		const paid = taxRows(tax({ yearTaxPaise: 0, deductedBeforePaise: 500_00 }));
		expect(paid.find((row) => row.field === 'taxDeductedBefore')?.hideWith).toBeUndefined();
		// A run made before the parts were kept prints the totals only.
		const old = taxRows({
			...tax(),
			slabTaxPaise: undefined,
			rebatePaise: undefined,
			surchargePaise: undefined,
			marginalReliefPaise: undefined,
			cessPaise: undefined,
		});
		expect(labels(old)).not.toContain('Tax by the slabs');
	});
});

/** A saved signature service with stand-ins; `admin` decides whether the person holds the Administrator role. */
function signatures(
	options: {
		admin?: boolean;
		/** False: built by hand without the access service, so nobody is known to be an Administrator. */
		resolver?: boolean;
		formats?: DocumentFormat[];
		clash?: boolean;
		download?: boolean;
		nameFails?: boolean;
	} = {},
) {
	const saved: DocumentSignature[] = [];
	const formats = new Map((options.formats ?? seedDocumentFormats()).map((row) => [row.id, row]));
	const audit: Array<{ action: string; entityId: string; metadata: unknown }> = [];
	const storage = {
		upload: vi.fn(async () => ({})),
		download: vi.fn(async () => {
			if (options.download === false) throw new Error('gone');
			return new Uint8Array([1, 2, 3]);
		}),
		createSignedDownloadUrl: vi.fn(async ({ key }: { key: string }) => `https://signed/${key}`),
	};
	const service = new DocumentSignaturesService(
		{
			list: async () => [...saved].reverse(),
			findById: async (id: string) => saved.find((row) => row.id === id) ?? null,
			create: async (row: DocumentSignature) => (saved.push(row), row),
		},
		{
			list: async () => [...formats.values()],
			findById: async (id: string) => formats.get(id) ?? null,
			update: async (row: DocumentFormat, version: number) =>
				options.clash
					? null
					: (formats.set(row.id, { ...row, version: version + 1 }), { ...row, version: version + 1 }),
		} as never,
		storage as never,
		{
			append: async (entry: { action: string; entityId: string; metadata: unknown }) => (
				audit.push(entry),
				entry
			),
		} as never,
		{ findByKey: async () => ({ id: 'role_admin' }) } as never,
		{ findActive: async () => ({ id: 'assign_1' }) } as never,
		{
			findById: async () => {
				if (options.nameFails) throw new Error('down');
				return { displayName: '', email: 'owner@saha-textile.test' };
			},
		} as never,
		// The one answer to who is an Administrator (the role on an active account).
		options.resolver === false
			? undefined
			: { isAdministrator: async (userId: string) => userId === 'adm_owner' && options.admin !== false },
	);
	return { service, saved, formats, audit, storage };
}

/** A PNG header of the picker's size, with room for a small body. */
const png = (width = 900, height = 300) => {
	const bytes = new Uint8Array(64);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	new DataView(bytes.buffer).setUint32(16, width);
	new DataView(bytes.buffer).setUint32(20, height);
	return Buffer.from(bytes).toString('base64');
};
const owner = { userId: 'adm_owner' } as never;

describe('saved signatures (PD6, revision 6)', () => {
	it('lets only a super admin change signatures', async () => {
		expect(await signatures().service.mayChange(owner)).toBe(true);
		expect(await signatures().service.mayChange(undefined)).toBe(false);
		expect(await signatures({ admin: false }).service.mayChange(owner)).toBe(false);
		expect(await signatures({ resolver: false }).service.mayChange(owner)).toBe(false);
		// The session guard's own answer is taken as it is, whatever the resolver would say.
		expect(
			await signatures({ admin: false }).service.mayChange({ userId: 'adm_x', administrator: true } as never),
		).toBe(true);
		expect(await signatures().service.mayChange({ userId: 'adm_owner', administrator: false } as never)).toBe(
			false,
		);
		await expect(
			signatures({ admin: false }).service.save({ png: png(), name: '', title: '' }, owner),
		).rejects.toBeInstanceOf(ForbiddenException);
		await expect(signatures().service.save({ png: png(), name: '', title: '' }, undefined)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
	});

	it('saves only the picker’s 900 × 300 PNG, privately, and logs it', async () => {
		const { service, saved, storage, audit } = signatures();
		await expect(service.save({ png: png(600, 600), name: '', title: '' }, owner)).rejects.toMatchObject({
			response: { message: 'document_signature_wrong_size' },
		});
		await expect(
			service.save(
				{ png: Buffer.from('not a png at all, really').toString('base64'), name: '', title: '' },
				owner,
			),
		).rejects.toBeInstanceOf(BadRequestException);
		const view = await service.save({ png: png(), name: 'Moulik Patra', title: 'Proprietor' }, owner);
		expect(view).toMatchObject({
			name: 'Moulik Patra',
			title: 'Proprietor',
			savedBy: 'adm_owner',
			savedByName: 'owner@saha-textile.test',
			usedOn: [],
		});
		expect(view.imageUrl).toBe(`https://signed/${signatureKey(view.id)}`);
		expect(storage.upload).toHaveBeenCalledWith(
			expect.objectContaining({
				key: `document-signatures/${view.id}.png`,
				visibility: 'private',
				contentType: 'image/png',
			}),
		);
		expect(saved).toHaveLength(1);
		expect(audit.map((row) => row.action)).toEqual(['document_format.signature.save']);
		// The saver's name can't be read: the signature is still saved.
		expect(
			(await signatures({ nameFails: true }).service.save({ png: png(), name: '', title: '' }, owner))
				.savedByName,
		).toBe('');
	});

	it('reads a signature that was saved as it is now, for a super admin alone', async () => {
		const { service } = signatures();
		const { id } = await service.save({ png: png(), name: 'Asha Roy', title: '' }, owner);
		await service.use('dfm_taxInvoice_standard', { blockId: 'signature', signatureId: id }, owner);
		expect(await service.saved(id, owner)).toMatchObject({
			id,
			name: 'Asha Roy',
			usedOn: ['taxInvoice:Saha Textile standard'],
			imageUrl: `https://signed/${signatureKey(id)}`,
		});
		await expect(service.saved(id, { userId: 'adm_x' } as never)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.saved('dsg_gone', owner)).rejects.toMatchObject({
			response: { issues: [{ code: 'once_saved_removed' }] },
		});
	});

	it('stamps a saved signature on a format and takes it off, keeping when each began', async () => {
		const { service, audit } = signatures();
		const sig = await service.save({ png: png(), name: 'Moulik Patra', title: '' }, owner);
		const stamped = await service.use(
			'dfm_taxInvoice_standard',
			{ blockId: 'signature', signatureId: sig.id },
			owner,
		);
		const block = stamped.blocks.find((row) => row.type === 'signature');
		expect(block?.signatureId).toBe(sig.id);
		expect(block?.signatureHistory?.map((row) => row.id)).toEqual([sig.id]);
		const list = await service.list(owner);
		expect(list.mayChange).toBe(true);
		expect(list.signatures[0]?.usedOn).toEqual(['taxInvoice:Saha Textile standard']);
		const off = await service.use('dfm_taxInvoice_standard', { blockId: 'signature', signatureId: null }, owner);
		expect(off.blocks.find((row) => row.type === 'signature')?.signatureHistory?.map((row) => row.id)).toEqual([
			sig.id,
			null,
		]);
		expect(audit.map((row) => row.action)).toEqual([
			'document_format.signature.save',
			'document_format.signature.use',
			'document_format.signature.remove',
		]);
	});

	it('refuses a missing format, a block with no signatory place, a missing signature and a clash', async () => {
		const { service } = signatures();
		await expect(
			service.use('dfm_none', { blockId: 'signature', signatureId: null }, owner),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			service.use('dfm_packingSlip_standard', { blockId: 'signature', signatureId: null }, owner),
		).rejects.toMatchObject({ response: { message: 'document_signature_no_place' } });
		await expect(
			service.use('dfm_taxInvoice_standard', { blockId: 'nothing', signatureId: null }, owner),
		).rejects.toBeInstanceOf(BadRequestException);
		await expect(
			service.use('dfm_taxInvoice_standard', { blockId: 'signature', signatureId: 'dsg_missing-123' }, owner),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			signatures({ clash: true }).service.use(
				'dfm_taxInvoice_standard',
				{ blockId: 'signature', signatureId: null },
				owner,
			),
		).rejects.toBeInstanceOf(ConflictException);
		// A document type without any signature block (none today) has no place either.
		const odd = { ...seedDocumentFormats()[0]!, id: 'dfm_odd', doc: 'nope' as DocumentKind };
		await expect(
			signatures({ formats: [odd] }).service.use('dfm_odd', { blockId: 'signature', signatureId: null }, owner),
		).rejects.toThrow();
	});

	it('gives a print the signature it was issued with, read once, and a blank line when there is none', async () => {
		const { service, storage } = signatures();
		const signed = block('signature', ['signatory'], {
			signatureId: 'dsg_new-12345678',
			signatureHistory: [
				{ id: 'dsg_old-12345678', from: '2026-11-01T00:00:00.000Z' },
				{ id: 'dsg_new-12345678', from: '2026-12-01T00:00:00.000Z' },
			],
		});
		expect(await service.imageFor([signed], '2026-11-15T00:00:00.000Z')).toBe('data:image/png;base64,AQID');
		expect(storage.download).toHaveBeenCalledWith('document-signatures/dsg_old-12345678.png');
		await service.imageFor([signed], '2026-11-20T00:00:00.000Z');
		expect(storage.download).toHaveBeenCalledTimes(1);
		expect(
			await service.imageFor([block('signature', ['computerMade'], { signatureId: 'dsg_new-12345678' })]),
		).toBeNull();
		expect(await service.imageFor([block('signature', ['signatory'])])).toBeNull();
		expect(await service.imageFor([block('footer', [])])).toBeNull();
		expect(await service.imageFor([{ ...signed, hidden: true }])).toBeNull();
		expect(await signatures({ download: false }).service.imageFor([signed])).toBeNull();
	});

	it('keeps the twenty signatures read last, and reads an older one again', async () => {
		const { service, storage } = signatures();
		const print = (n: number) =>
			service.imageFor([block('signature', ['signatory'], { signatureId: `dsg_${n}-12345678` })]);
		for (let n = 1; n <= 21; n += 1) await print(n);
		await print(21);
		await print(2);
		expect(storage.download).toHaveBeenCalledTimes(21);
		expect(await print(1)).toBe('data:image/png;base64,AQID');
		expect(storage.download).toHaveBeenCalledTimes(22);
	});
});

describe('formats keep their signatures (PD6)', () => {
	const stamped = (id: string | null) =>
		block('signature', ['signatory'], {
			signatureId: id,
			signatureHistory: [{ id, from: '2026-12-01T00:00:00.000Z' }],
		});

	it('keeps the stored signature whatever a save sends, and sends none for a block that never had one', () => {
		const kept = keepSignatures(
			[stamped('dsg_a-12345678')],
			[block('signature', ['signatory'], { signatureId: 'dsg_forged-123', signatoryName: 'New' })],
		);
		expect(kept[0]).toMatchObject({ signatureId: 'dsg_a-12345678', signatoryName: 'New' });
		const fresh = keepSignatures([], [block('signature', ['signatory'], { signatureId: 'dsg_forged-123' })]);
		expect(fresh[0]?.signatureId).toBeUndefined();
		// A signature taken off stays off: its history is kept.
		expect(keepSignatures([stamped(null)], [block('signature', ['signatory'])])[0]?.signatureHistory).toHaveLength(
			1,
		);
		// A block stamped before histories were kept, or only with a history, keeps what it has.
		expect(
			keepSignatures([block('signature', [], { signatureId: 'dsg_a-12345678' })], [block('signature', [])])[0],
		).toMatchObject({ signatureId: 'dsg_a-12345678', signatureHistory: [] });
		expect(
			keepSignatures(
				[block('signature', [], { signatureHistory: [{ id: null, from: '2026-12-01T00:00:00.000Z' }] })],
				[block('signature', [])],
			)[0]?.signatureId,
		).toBeNull();
	});

	it('copies a format with its signature from today, and prints the signature of the document’s day', async () => {
		const format = {
			...seedDocumentFormats().find((row) => row.doc === 'payslip')!,
			blocks: [...ourBlocks('payslip').filter((row) => row.type !== 'signature'), stamped('dsg_a-12345678')],
		};
		const store = new Map([[format.id, format]]);
		const imageFor = vi.fn(async () => 'data:image/png;base64,QQ');
		const rendered: Array<{ html: string }> = [];
		const service = new DocumentFormatsService(
			{
				list: async () => [...store.values()],
				findById: async (id: string) => store.get(id) ?? null,
				findActive: async () => format,
				create: async (row: DocumentFormat) => (store.set(row.id, row), row),
				update: async (row: DocumentFormat) => row,
			} as never,
			{ get: async () => null } as never,
			{
				logo: async () => ({ asset: null, themeColor: null }),
				brandFacts: async () => ({ shopName: 'Saha Textile' }),
				loadStatic: async () => [],
			} as never,
			{ renderPdf: async (request: { html: string }) => (rendered.push(request), new Uint8Array([1])) } as never,
			null,
			{ imageFor },
		);
		// A block whose signature was taken off copies as taken off.
		store.set('dfm_off', {
			...format,
			id: 'dfm_off',
			blocks: [
				block('signature', ['signatory'], {
					signatureHistory: [{ id: null, from: '2026-12-01T00:00:00.000Z' }],
				}),
			],
		});
		expect((await service.duplicate('dfm_off', 'adm_owner')).blocks[0]?.signatureHistory?.[0]?.id).toBeNull();
		const copy = await service.duplicate(format.id, 'adm_owner');
		const history = copy.blocks.find((row) => row.type === 'signature')?.signatureHistory ?? [];
		expect(history).toHaveLength(1);
		expect(history[0]?.id).toBe('dsg_a-12345678');
		expect(history[0]?.from).not.toBe('2026-12-01T00:00:00.000Z');
		expect(
			await service.previewHtml(format.id, { paper: 'a4', blocks: format.blocks, selected: 'signature' }),
		).toContain('dz-sig-outline');
		await service.renderActive('payslip', { ...previewDocument('payslip'), issuedAt: '2026-12-02T00:00:00.000Z' });
		// §9b: no location signature on this document (its seller has none of its own).
		expect(imageFor).toHaveBeenLastCalledWith(format.blocks, '2026-12-02T00:00:00.000Z', null);
		expect(rendered[0]?.html).toContain('data:image/png;base64,QQ');
	});
});

describe('the signature endpoints', () => {
	it('lists, saves and stamps through the signature service', async () => {
		const calls: string[] = [];
		const controller = new DocumentFormatsController(
			{} as never,
			{
				list: async () => (calls.push('list'), { signatures: [], mayChange: false }),
				save: async () => (calls.push('save'), {}),
				use: async () => (calls.push('use'), {}),
			} as never,
		);
		await controller.signatureList(owner);
		await controller.saveSignature({ png: 'x', name: '', title: '' }, owner);
		await controller.useSignature('dfm_1', { blockId: 'signature', signatureId: null }, owner);
		expect(calls).toEqual(['list', 'save', 'use']);
	});
});
