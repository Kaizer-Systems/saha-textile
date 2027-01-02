import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type {
	DocumentBlock,
	DocumentFormat,
	DocumentIssuer,
	DocumentKind,
	DocumentOutput,
	TaxRuleEntry,
	TaxRuleSetContent,
} from '@saha-textile/contracts';
import {
	DOCUMENT_FIELDS_RULE_SET,
	type DocumentIssuerRepository,
	type DocumentRenderRequest,
	ourBlocks,
	seedDocumentFormats,
	starterTemplates,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DocumentFormatsController } from '../src/documents/document-formats.controller';
import { previewDocument } from '../src/documents/document-previews';
import { DocumentFormatsService, issuedMoment } from '../src/documents/document-formats.service';
import { STATEMENT_PRINTER } from '../src/documents/statement-printer';

/**
 * Locations brief §9 and §9b (part 8, 11 Dec 2026) in the document formats service: each document's seller details
 * from its own location (kept from its first print, as they were on its issue day), formats saved before the seller
 * lines read with them, a statement's PDF and Excel formats, the builder's preview as a location, and the Brand Kit's
 * logo for the gift card.
 */

const LOGO = { name: 'logo', contentType: 'image/png', data: new Uint8Array([1, 2, 3]) };
const place = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	name: `${id} name`,
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: '2026-01-01',
	address: `${id} road`,
	city: 'Kolkata',
	pin: '700001',
	stateCode: '19',
	phone: '',
	email: '',
	gstRegistrationId: null,
	signatureId: null,
	...over,
});
const LOCATIONS = [
	place('loc_bar', { name: 'Barasat warehouse', gstRegistrationId: 'reg_wb' }),
	place('loc_aga', {
		name: 'Agartala store',
		createdAt: '2026-03-01',
		stateCode: '16',
		gstRegistrationId: 'reg_tr',
		signatureId: 'dsg_aga',
	}),
	place('loc_mad', { name: 'Madhyamgram store', createdAt: '2026-02-01' }),
];
const REGISTRATIONS: Record<string, unknown> = {
	reg_wb: { id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', legalName: 'Ananya Sen', tradeName: '' },
	reg_tr: { id: 'reg_tr', gstin: '16DBYPS6736R1Z5', stateCode: '16', legalName: 'Ananya Sen', tradeName: '' },
};
const SHOP = {
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
	gstin: '19DBYPS6736R1ZZ',
	address: '11/1A, K.B. Bose Road',
	city: 'Barasat',
	pin: '700124',
	phone: '+91 33 0000 0000',
	email: 'wecare@saha-textile.test',
};

/** The document-line rules as the library installs them (builder K's RS-DOC-FIELDS: rule 46's lines, the PAN). */
const LINE_ENTRIES = (
	starterTemplates('2026-12-12T00:00:00.000Z')
		.find((template) => template.code === DOCUMENT_FIELDS_RULE_SET)
		?.versions.at(-1)?.content as TaxRuleSetContent
).entries;
const TODAY_RULES = { entries: LINE_ENTRIES, day: '2026-12-12' };

type KeptWhen = Parameters<DocumentIssuerRepository['keep']>[2];

interface Options {
	/** The installed document-line rules (default: the library's); null: an older composition without them. */
	lineEntries?: TaxRuleEntry[] | null;
	formats?: DocumentFormat[];
	places?: unknown[] | null | 'fails';
	versionAt?: 'none' | 'fails' | ((id: string, at: string) => unknown);
	shop?: unknown;
	shopFails?: boolean;
	company?: 'none' | 'fails';
	/** What the company's record says, where a test needs more than the usual one. */
	profile?: Record<string, unknown>;
	kept?: 'none' | 'findFails' | 'keepFails' | 'slipMeanwhile';
	signatures?: 'none' | 'fails' | 'missing';
	brandFails?: boolean;
	logo?: boolean;
	modules?: 'none' | 'empty';
	signatureFiles?: boolean;
	/** Somebody else saved the format first. */
	updateClash?: boolean;
}

function setup(options: Options = {}) {
	const store = new Map((options.formats ?? seedDocumentFormats(TODAY_RULES)).map((row) => [row.id, row]));
	const created: DocumentFormat[] = [];
	const repo = {
		list: async () => [...store.values()],
		findById: async (id: string) => store.get(id) ?? null,
		findActive: vi.fn(
			async (doc: DocumentKind, output: DocumentOutput = 'pdf') =>
				[...store.values()].find((row) => row.doc === doc && row.active && (row.output ?? 'pdf') === output) ??
				null,
		),
		create: async (row: DocumentFormat) => (store.set(row.id, row), created.push(row), row),
		update: async (row: DocumentFormat) => (options.updateClash ? null : (store.set(row.id, row), row)),
		switchOn: async (id: string) => {
			const on = store.get(id);
			if (!on) return null;
			const off = [...store.values()].find((row) => row.doc === on.doc && row.active && row.id !== id) ?? null;
			if (off) store.set(off.id, { ...off, active: false });
			store.set(id, { ...on, active: true });
			return { on: { ...on, active: true }, off };
		},
	};
	const paperwork = {
		logo: async () => ({ asset: options.logo ? LOGO : null, shopName: 'Saha Textile', themeColor: '#123456' }),
		brandFacts: async () => {
			if (options.brandFails) throw new Error('down');
			return { shopName: 'Brand Shop', logoUrl: null };
		},
		loadStatic: async () => [],
	};
	const rendered: DocumentRenderRequest[] = [];
	const renderer = {
		renderPdf: async (request: DocumentRenderRequest) => (rendered.push(request), new Uint8Array([37])),
	};
	const shop = {
		get: async () => {
			if (options.shopFails) throw new Error('down');
			return options.shop === undefined ? SHOP : options.shop;
		},
	};
	const imageFor = vi.fn(async (_blocks: unknown, _at?: string, own?: string | null) =>
		own ? `data:image/png;base64,${own}` : null,
	);
	const printer = {
		preview: vi.fn(async (_doc: string, output: string) => ({
			html: `<statement ${output}>`,
			file: async () => ({
				fileName: `pl.${output}`,
				contentType: output,
				data: new Uint8Array([output.length]),
			}),
		})),
	};
	const modules = {
		get: vi.fn((token: unknown) => (options.modules === 'empty' || token !== STATEMENT_PRINTER ? null : printer)),
	};
	const versionAt =
		options.versionAt === 'fails'
			? async () => Promise.reject(new Error('down'))
			: typeof options.versionAt === 'function'
				? options.versionAt
				: async () => null;
	const places =
		options.places === null
			? null
			: {
					list: async () => {
						if (options.places === 'fails') throw new Error('down');
						return (options.places as unknown[] | undefined) ?? LOCATIONS;
					},
					...(options.versionAt === 'none' ? {} : { versionAt }),
				};
	const company =
		options.company === 'none'
			? null
			: {
					getProfile: async () => {
						if (options.company === 'fails') throw new Error('down');
						return {
							legalName: 'Ananya Sen',
							tradeName: 'K.R. Marketing',
							pan: 'DBYPS6736R',
							...options.profile,
						};
					},
					getRegistration: vi.fn(async (id: string) => {
						if (options.company === 'fails') throw new Error('down');
						return REGISTRATIONS[id] ?? null;
					}),
					findRegistrationByGstin: vi.fn(async (gstin: string) => {
						if (options.company === 'fails') throw new Error('down');
						return (
							Object.values(REGISTRATIONS).find((r) => (r as { gstin: string }).gstin === gstin) ?? null
						);
					}),
				};
	const keptRows = new Map<string, { issuer: DocumentIssuer; keptAt: string }>();
	let slips = 0;
	const kept =
		options.kept === 'none'
			? null
			: {
					find: vi.fn(async (key: string) => {
						if (options.kept === 'findFails') throw new Error('down');
						return { kept: keptRows.get(key) ?? null, slips };
					}),
					keep: vi.fn(async (key: string, issuer: DocumentIssuer, when: KeptWhen) => {
						if (options.kept === 'keepFails') throw new Error('down');
						if (options.kept === 'slipMeanwhile') slips = 1;
						if (when.slips !== slips) return null;
						const before = keptRows.get(key);
						const row = before && before.keptAt >= when.issuedAt ? before : { issuer, keptAt: when.at };
						keptRows.set(key, row);
						return row;
					}),
				};
	const signatures =
		options.signatures === 'none'
			? null
			: {
					findById: async (id: string) => {
						if (options.signatures === 'fails') throw new Error('down');
						return options.signatures === 'missing'
							? null
							: { id, name: 'Store manager', title: 'Manager' };
					},
				};
	const ruleSetEntries = vi.fn(async () => options.lineEntries ?? LINE_ENTRIES);
	const service = new DocumentFormatsService(
		repo as never,
		{ get: async () => null } as never,
		paperwork as never,
		renderer as never,
		shop as never,
		options.signatureFiles === false ? null : ({ imageFor } as never),
		options.modules === 'none' ? null : (modules as never),
		places as never,
		company as never,
		kept as never,
		signatures as never,
		options.lineEntries === null ? null : ({ ruleSetEntries } as never),
	);
	return { service, store, repo, created, kept, keptRows, company, imageFor, printer, rendered, ruleSetEntries };
}

const issuerOf = (seller: { issuer?: DocumentIssuer }) => seller.issuer as DocumentIssuer;

describe('a document’s seller details from its own location (§9b)', () => {
	it('prints the document’s location with its registration and signature, and keeps the copy from its first print', async () => {
		const made = setup();
		const seller = await made.service.sellerOf({
			doc: 'taxInvoice',
			id: 'ti_1',
			locationId: 'loc_aga',
			issuedAt: '2026-11-20T05:00:00.000Z',
		});
		expect(seller.name).toBe('Ananya Sen');
		expect(issuerOf(seller)).toMatchObject({
			locationId: 'loc_aga',
			gstin: '16DBYPS6736R1Z5',
			stateName: 'Tripura',
			phone: '+91 33 0000 0000',
			signature: { id: 'dsg_aga', name: 'Store manager', title: 'Manager' },
			asOf: '2026-11-20T05:00:00.000Z',
		});
		expect(made.kept?.keep).toHaveBeenCalledWith('taxInvoice:ti_1', issuerOf(seller), {
			at: expect.any(String),
			issuedAt: '2026-11-20T05:00:00.000Z',
			slips: 0,
		});
		// Printed again after the location moved: the kept copy, as issued.
		made.keptRows.set('taxInvoice:ti_1', {
			issuer: { ...issuerOf(seller), city: 'Kept city' },
			keptAt: '2026-11-20T05:00:00.000Z',
		});
		const again = await made.service.sellerOf({
			doc: 'taxInvoice',
			id: 'ti_1',
			locationId: 'loc_mad',
			issuedAt: '2026-11-20T05:00:00.000Z',
		});
		expect(issuerOf(again).city).toBe('Kept city');
		expect(made.kept?.keep).toHaveBeenCalledTimes(1);
	});

	it('shows a paper on a screen with the details its print has, and keeps none by looking', async () => {
		const made = setup();
		const slip = {
			doc: 'payslip',
			id: '2026-11:emp_1',
			locationId: 'loc_aga',
			issuedAt: '2026-11-20T05:00:00.000Z',
		} as const;
		const seen = await made.service.shownOf(slip);
		expect(seen).toMatchObject({ locationId: 'loc_aga', stateName: 'Tripura' });
		expect(made.kept?.keep).not.toHaveBeenCalled();
		const printed = issuerOf(await made.service.sellerOf(slip));
		expect(printed).toEqual(seen);
		made.keptRows.set('payslip:2026-11:emp_1', {
			issuer: { ...printed, legalName: 'As printed' },
			keptAt: '2026-11-21T05:00:00.000Z',
		});
		expect((await made.service.shownOf(slip)).legalName).toBe('As printed');
	});

	it('prints a draft with today’s details and keeps none of them, so the note issued later takes its own', async () => {
		const made = setup();
		const draft = { doc: 'creditNote', id: 'cn_7', locationId: 'loc_bar', issuedAt: null } as const;
		expect(issuerOf(await made.service.sellerOf(draft)).city).toBe('Kolkata');
		expect([made.kept?.find, made.kept?.keep].map((asked) => asked?.mock.calls)).toEqual([[], []]);
		// A copy that a draft's print kept before drafts were told apart: the issued note replaces it, once.
		const old = issuerOf(await made.service.sellerOf(draft));
		made.keptRows.set('creditNote:cn_7', {
			issuer: { ...old, city: 'Old town' },
			keptAt: '2026-11-24T05:00:00.000Z',
		});
		const issued = { ...draft, issuedAt: '2026-11-25T05:00:00.000Z' };
		expect(issuerOf(await made.service.sellerOf(issued)).city).toBe('Kolkata');
		expect(issuerOf(await made.service.sellerOf(issued)).city).toBe('Kolkata');
		expect(made.kept?.keep).toHaveBeenCalledTimes(1);
	});

	it('gives a paper dated earlier than it was typed the shop’s details of its own day', async () => {
		const versionAt = vi.fn(async (id: string, at: string) => ({
			...LOCATIONS[0],
			id,
			city: at < '2026-11-22T00:00:00.000Z' ? 'Old Barasat' : 'New Barasat',
		}));
		const made = setup({ versionAt });
		// A leaf of 20 November typed in on the 25th; the shop moved on the 22nd.
		const typed = { doc: 'taxInvoice', locationId: 'loc_bar', issuedAt: '2026-11-25T05:00:00.000Z' } as const;
		const leaf = await made.service.sellerOf({ ...typed, id: 'ti_leaf', day: '2026-11-20' });
		// What was written down by the day it was typed counts, for the leaf's own day.
		expect(versionAt).toHaveBeenLastCalledWith('loc_bar', '2026-11-20T18:29:59.999Z', {
			day: '2026-11-20',
			known: typed.issuedAt,
			paper: 'taxInvoice:ti_leaf',
		});
		expect(issuerOf(leaf)).toMatchObject({ city: 'Old Barasat', asOf: '2026-11-20T18:29:59.999Z' });
		// Dated the day it is issued: the moment of issue itself, so what changes later that day is not on it.
		const same = await made.service.sellerOf({ ...typed, id: 'ti_same', day: '2026-11-25' });
		expect(versionAt).toHaveBeenLastCalledWith('loc_bar', typed.issuedAt, {
			day: '2026-11-25',
			known: typed.issuedAt,
			paper: 'taxInvoice:ti_same',
		});
		expect(issuerOf(same).city).toBe('New Barasat');
		// The copy is kept under the issue, so the leaf's next print finds it.
		expect(issuerOf(await made.service.sellerOf({ ...typed, id: 'ti_leaf', day: '2026-11-20' })).city).toBe(
			'Old Barasat',
		);
		expect(made.kept?.keep).toHaveBeenCalledTimes(2);
	});

	it('names the company, and its registration, as on the paper’s own day, however late it is first printed', async () => {
		const row = (legalName: string, over: Record<string, unknown> = {}) => ({
			id: legalName,
			from: null,
			recordedAt: '2026-04-01T05:00:00.000Z',
			recordedBy: null,
			kind: 'first',
			reason: null,
			legalName,
			tradeName: 'K.R. Marketing',
			...over,
		});
		// Renamed from 1 December; written down on the 10th.
		const renamed = { from: '2026-12-01', recordedAt: '2026-12-10T05:00:00.000Z', kind: 'day' };
		const names = [
			row('Ananya Sen', { pan: 'DBYPS6736R' }),
			row('Ananya Sen and Sons', { pan: 'DBYPS6736R', ...renamed }),
		];
		const made = setup({ profile: { legalName: 'Ananya Sen and Sons', names } });
		made.company?.getRegistration.mockResolvedValue({
			...(REGISTRATIONS['reg_wb'] as object),
			legalName: 'Ananya Sen and Sons',
			names: [row('Ananya Sen'), row('Ananya Sen and Sons', renamed)],
		});
		const on = async (issuedAt: string | null, day?: string) => {
			const ref = { doc: 'taxInvoice', id: issuedAt && `ti_${issuedAt}${day}`, locationId: 'loc_bar' } as const;
			const { legalName, registeredName } = issuerOf(await made.service.sellerOf({ ...ref, issuedAt, day }));
			return [legalName, registeredName];
		};
		const [old, now] = [
			['Ananya Sen', 'Ananya Sen'],
			['Ananya Sen and Sons', 'Ananya Sen and Sons'],
		];
		expect(await on('2026-11-30T05:00:00.000Z')).toEqual(old);
		// Issued after the day of the change, before anybody had written it down: as it was issued.
		expect(await on('2026-12-05T05:00:00.000Z')).toEqual(old);
		expect(await on('2026-12-11T05:00:00.000Z')).toEqual(now);
		// Leaves typed in on the 12th, of a day before the change and of one after it.
		expect(await on('2026-12-12T05:00:00.000Z', '2026-11-28')).toEqual(old);
		expect(await on('2026-12-12T05:00:00.000Z', '2026-12-05')).toEqual(now);
		// A working paper is of today.
		expect(await on(null)).toEqual(now);
	});

	it('names the former name beside the new one on a letter, for the time and the companies the rules say', async () => {
		const row = (legalName: string, from: string | null) => ({
			...{ id: legalName, from, recordedAt: `${from ?? '2026-04-01'}T05:00:00.000Z`, recordedBy: null },
			...{ kind: from ? 'day' : 'first', reason: null, legalName, tradeName: 'K.R. Marketing', pan: null },
		});
		const names = [row('Old Looms Pvt Ltd', null), row('New Looms Pvt Ltd', '2027-01-05')];
		const profile = { kind: 'private_limited', legalName: 'New Looms Pvt Ltd', names };
		const former = async (made: ReturnType<typeof setup>, doc: DocumentKind, day: string) => {
			const ref = { doc, id: `${doc}_${day}`, locationId: 'loc_bar', issuedAt: `${day}T05:00:01.000Z` };
			return issuerOf(await made.service.sellerOf(ref)).formerNames;
		};
		const made = setup({ profile });
		expect(await former(made, 'revisionLetter', '2027-01-04')).toBeUndefined();
		expect(await former(made, 'revisionLetter', '2027-01-05')).toEqual(['Old Looms Pvt Ltd']);
		expect(await former(made, 'revisionLetter', '2029-01-04')).toEqual(['Old Looms Pvt Ltd']);
		expect(await former(made, 'revisionLetter', '2029-01-05')).toBeUndefined();
		// Whether a tax invoice says it is for the CA to answer.
		expect(await former(made, 'taxInvoice', '2027-01-05')).toBeUndefined();
		const firm = setup({ profile: { ...profile, kind: 'partnership' } });
		expect(await former(firm, 'revisionLetter', '2027-01-05')).toBeUndefined();
		const without = setup({ profile, lineEntries: null });
		expect(await former(without, 'revisionLetter', '2027-01-05')).toBeUndefined();

		// Rules that could not be read: the paper prints without, and the next print keeps its details.
		const broken = setup({ profile });
		broken.ruleSetEntries.mockRejectedValueOnce(new Error('down'));
		expect(await former(broken, 'revisionLetter', '2027-01-06')).toBeUndefined();
		expect(await former(broken, 'revisionLetter', '2027-01-06')).toEqual(['Old Looms Pvt Ltd']);
	});

	it('tells an issued paper from a draft by its number', () => {
		const createdAt = '2026-11-20T05:00:00.000Z';
		expect(issuedMoment({ number: null, createdAt, issuedAt: null })).toBeNull();
		expect(issuedMoment({ number: 'CN/1', createdAt, issuedAt: '2026-11-25T05:00:00.000Z' })).toBe(
			'2026-11-25T05:00:00.000Z',
		);
		expect(issuedMoment({ number: 'DN/1', createdAt })).toBe(createdAt);
	});

	it('reads the location as it was on the issue day, and an invoice’s own registration', async () => {
		const versionAt = vi.fn(async (id: string) => ({ ...LOCATIONS[2], id, city: 'Old Madhyamgram' }));
		const made = setup({ versionAt });
		const seller = await made.service.sellerOf({
			doc: 'creditNote',
			id: 'cn_1',
			locationId: 'loc_mad',
			registrationId: 'reg_wb',
			issuedAt: '2026-06-01T00:00:00.000Z',
		});
		expect(versionAt).toHaveBeenCalledWith('loc_mad', '2026-06-01T00:00:00.000Z', {
			day: '2026-06-01',
			known: '2026-06-01T00:00:00.000Z',
			paper: 'creditNote:cn_1',
		});
		expect(issuerOf(seller)).toMatchObject({ city: 'Old Madhyamgram', gstin: '19DBYPS6736R1ZZ' });
		// A location saved before versions were kept, or one whose history can't be read: as it is now.
		const now = await setup({ versionAt: 'fails' }).service.sellerOf({
			doc: 'receipt',
			id: null,
			locationId: 'loc_mad',
			issuedAt: null,
		});
		expect(issuerOf(now).city).toBe('Kolkata');
		const noHistory = await setup({ versionAt: 'none' }).service.sellerOf({
			doc: 'receipt',
			id: null,
			locationId: 'loc_mad',
			issuedAt: null,
		});
		expect(issuerOf(noHistory).city).toBe('Kolkata');
	});

	it('prints the default stock location for a document that records none, the company for one that is company-wide', async () => {
		const made = setup();
		const plain = await made.service.sellerOf({ doc: 'journal', id: null, locationId: null, issuedAt: null });
		expect(issuerOf(plain)).toMatchObject({ locationId: 'loc_bar', gstin: '19DBYPS6736R1ZZ', signature: null });
		// Form 16 (under the TAN): no location; the principal GSTIN's registration from Shop details.
		const wide = await made.service.sellerOf({
			doc: 'form16',
			id: null,
			locationId: 'loc_aga',
			issuedAt: null,
			companyWide: true,
		});
		expect(issuerOf(wide)).toMatchObject({ locationId: null, gstin: '19DBYPS6736R1ZZ', city: 'Barasat' });
		expect(made.company?.findRegistrationByGstin).toHaveBeenCalledWith('19DBYPS6736R1ZZ');
		// A location with no registration of its own bills under the principal GSTIN; one that is gone reads as none.
		const store = await made.service.sellerOf({ doc: 'receipt', id: null, locationId: 'loc_mad', issuedAt: null });
		expect(issuerOf(store)).toMatchObject({ locationId: 'loc_mad', gstin: '19DBYPS6736R1ZZ', city: 'Kolkata' });
		const gone = await made.service.sellerOf({ doc: 'receipt', id: null, locationId: 'loc_gone', issuedAt: null });
		expect(issuerOf(gone)).toMatchObject({ locationId: null, gstin: '19DBYPS6736R1ZZ' });
	});

	it('goes on with what it can read: no locations, no shop, no company, no signatures, no kept copies', async () => {
		const blind = setup({
			places: 'fails',
			shopFails: true,
			company: 'fails',
			kept: 'findFails',
			brandFails: true,
		});
		const seller = await blind.service.sellerOf({
			doc: 'taxInvoice',
			id: 'ti_9',
			locationId: null,
			issuedAt: '2026-11-20T05:00:00.000Z',
		});
		expect(issuerOf(seller)).toMatchObject({ locationId: null, legalName: 'Saha Textile', gstin: null });
		expect(blind.kept?.keep).not.toHaveBeenCalled();
		const none = setup({ places: null, shop: null, company: 'none', kept: 'none', signatures: 'none' });
		expect(
			issuerOf(
				await none.service.sellerOf({
					doc: 'taxInvoice',
					id: 'ti_9',
					locationId: 'loc_aga',
					issuedAt: '2026-11-20T05:00:00.000Z',
				}),
			),
		).toMatchObject({
			locationId: null,
			legalName: 'Brand Shop',
		});
		// A registration or signature that can't be read, or is gone.
		const shaky = setup({ signatures: 'fails' });
		shaky.company?.getRegistration.mockRejectedValueOnce(new Error('down'));
		expect(
			issuerOf(await shaky.service.sellerOf({ doc: 'receipt', id: null, locationId: 'loc_aga', issuedAt: null })),
		).toMatchObject({
			gstin: null,
			signature: null,
		});
		expect(
			issuerOf(
				await setup({ signatures: 'missing' }).service.sellerOf({
					doc: 'receipt',
					id: null,
					locationId: 'loc_aga',
					issuedAt: null,
				}),
			).signature,
		).toBeNull();
		expect(
			issuerOf(
				await setup({ signatures: 'none' }).service.sellerOf({
					doc: 'receipt',
					id: null,
					locationId: 'loc_aga',
					issuedAt: null,
				}),
			).signature,
		).toBeNull();
		// Shop details with no GSTIN: nothing to look up; a lookup that fails: no registration.
		const noGstin = setup({ shop: { ...SHOP, gstin: null } });
		expect(
			issuerOf(
				await noGstin.service.sellerOf({ doc: 'receipt', id: null, locationId: 'loc_mad', issuedAt: null }),
			).gstin,
		).toBeNull();
		expect(noGstin.company?.findRegistrationByGstin).not.toHaveBeenCalled();
		const lookupFails = setup();
		lookupFails.company?.findRegistrationByGstin.mockRejectedValueOnce(new Error('down'));
		expect(
			issuerOf(
				await lookupFails.service.sellerOf({ doc: 'receipt', id: null, locationId: 'loc_mad', issuedAt: null }),
			).gstin,
		).toBeNull();
	});

	it.each<[string, Options]>([
		['the locations', { places: 'fails' }],
		[
			'the location as it was that day',
			{ versionAt: vi.fn(async () => null).mockRejectedValueOnce(new Error('down')) },
		],
		['Shop details', { shopFails: true }],
		['the company', { company: 'fails' }],
		['the brand', { brandFails: true }],
		['the signature', { signatures: 'fails' }],
		['the registration', {}],
	])('doesn’t keep a paper’s details when %s couldn’t be read; the next print does', async (what, broken) => {
		const made = setup(broken);
		if (what === 'the registration') made.company?.getRegistration.mockRejectedValueOnce(new Error('down'));
		const ref = {
			doc: 'taxInvoice',
			id: 'ti_1',
			locationId: 'loc_aga',
			issuedAt: '2026-11-20T05:00:00.000Z',
		} as const;
		await made.service.sellerOf(ref);
		expect(made.kept?.keep).not.toHaveBeenCalled();
		for (const key of ['places', 'shopFails', 'company', 'brandFails', 'signatures'] as const) delete broken[key];
		const seller = await made.service.sellerOf(ref);
		expect(made.kept?.keep).toHaveBeenCalledTimes(1);
		expect(issuerOf(seller)).toMatchObject({
			locationId: 'loc_aga',
			gstin: '16DBYPS6736R1Z5',
			signature: { id: 'dsg_aga' },
		});
	});

	it('prints today’s details when the copy can’t be kept', async () => {
		const failing = setup({ kept: 'keepFails' });
		expect(
			issuerOf(
				await failing.service.sellerOf({
					doc: 'receipt',
					id: 'rc_1',
					locationId: 'loc_bar',
					issuedAt: '2026-11-20T05:00:00.000Z',
				}),
			),
		).toMatchObject({
			locationId: 'loc_bar',
		});
	});

	it('reads the details again when a slip put the paper right while they were read', async () => {
		const { service, kept, keptRows } = setup({ kept: 'slipMeanwhile' });
		const paper = { doc: 'receipt', id: 'rc_1', locationId: 'loc_bar' } as const;
		const seller = await service.sellerOf({ ...paper, issuedAt: '2026-11-20T05:00:00.000Z' });
		expect(issuerOf(seller)).toMatchObject({ locationId: 'loc_bar' });
		expect(kept?.keep.mock.calls.map(([, , when]) => when.slips)).toEqual([0, 1]);
		expect(keptRows.get('receipt:rc_1')?.issuer).toEqual(issuerOf(seller));
	});

	it('gives the shop’s own seller as the default stock location’s once the locations are known', async () => {
		const made = setup();
		const seller = await made.service.seller({ name: 'Example', lines: [] });
		expect(issuerOf(seller)).toMatchObject({ locationId: 'loc_bar' });
	});
});

describe('formats saved before the seller lines (§9b)', () => {
	const oldBrand: DocumentBlock = {
		id: 'brand',
		type: 'brand',
		hidden: false,
		fields: ['logo', 'seller', 'phone'],
		heading: '',
		text: '',
		sizes: {},
	};
	const old = (): DocumentFormat => ({
		...(seedDocumentFormats(TODAY_RULES).find((row) => row.id === 'dfm_taxInvoice_standard') as DocumentFormat),
		id: 'dfm_old',
		seeded: false,
		blocks: [oldBrand, ...ourBlocks('taxInvoice', 'pdf', TODAY_RULES).filter((block) => block.type !== 'brand')],
	});

	it('reads with the seller lines in place of the party tick, keeping the logo and phone', async () => {
		const made = setup({ formats: [old()] });
		const brand = (await made.service.one('dfm_old')).blocks.find((block) => block.type === 'brand');
		expect(brand?.fields).toEqual(['logo', 'legalName', 'name', 'address', 'state', 'gstin', 'phone', 'pan']);
		// The active format reads the same way when a document prints.
		expect((await made.service.activeFormat('taxInvoice')).blocks[0]?.fields).toContain('legalName');
		// A format that already has the lines reads as saved.
		const fresh = setup();
		expect((await fresh.service.one('dfm_taxInvoice_standard')).blocks).toEqual(
			ourBlocks('taxInvoice', 'pdf', TODAY_RULES),
		);
	});
});

describe('the seller lines the law locks, by dated rules (owner lock, 12 Dec 2026)', () => {
	const entry = (line: string, print: 'locked' | 'ticked', from: string, to: string | null = null) =>
		({
			key: `seller_${line}`,
			name: line,
			code: '',
			ratePercent: 0,
			expenseRole: null,
			kinds: null,
			from,
			to,
			source: 'test',
			caReview: 'pending',
			limitINR: null,
			limitPer: null,
			due: null,
			field: { documents: 'gst', line, print },
		}) as TaxRuleEntry;
	/** Rule 46's lines, and the PAN: ticked to 31 December 2026, locked from 1 January 2027 (a made-up change). */
	const DATED = [
		...LINE_ENTRIES.filter((row) => row.field?.line !== 'pan'),
		entry('pan', 'ticked', '2017-07-01', '2026-12-31'),
		entry('pan', 'locked', '2027-01-01'),
	];
	const noPan = (blocks: readonly DocumentBlock[]) =>
		blocks.map((block) =>
			block.type === 'brand' ? { ...block, fields: block.fields.filter((field) => field !== 'pan') } : block,
		);
	const invoice = (issuedAt?: string, seller: unknown = { name: 'K.R. Marketing', lines: [] }) =>
		({
			doc: 'taxInvoice',
			title: 'Tax invoice',
			number: 'TI/26-27/000001',
			date: '31 Dec 2026',
			seller,
			...(issuedAt ? { issuedAt } : {}),
			values: {},
			parties: {},
		}) as never;

	it('prints each document by the rules of its own date, whatever its format was saved with', async () => {
		const saved = {
			...(seedDocumentFormats(TODAY_RULES).find((row) => row.id === 'dfm_taxInvoice_standard') as DocumentFormat),
			blocks: noPan(ourBlocks('taxInvoice', 'pdf', TODAY_RULES)),
		};
		const made = setup({ formats: [saved], lineEntries: DATED });
		const seller = await made.service.sellerOf({ doc: 'taxInvoice', id: null, locationId: null, issuedAt: null });
		// Issued at 11 pm on 31 December in India (17:29 UTC): the PAN is still only ticked, so as saved.
		await made.service.renderActive('taxInvoice', invoice('2026-12-31T17:29:00.000Z', seller));
		expect(made.ruleSetEntries).toHaveBeenLastCalledWith(DOCUMENT_FIELDS_RULE_SET);
		expect(made.rendered.at(-1)?.html).not.toContain('PAN DBYPS6736R');
		// Issued on 1 January in India: locked from that day, so it prints.
		await made.service.renderActive('taxInvoice', invoice('2026-12-31T18:31:00.000Z', seller));
		expect(made.rendered.at(-1)?.html).toContain('PAN DBYPS6736R');
		// Both in one file: each by its own day.
		await made.service.renderActiveCopies('taxInvoice', [
			invoice('2026-12-31T17:29:00.000Z', seller),
			invoice('2026-12-31T18:31:00.000Z', seller),
		]);
		const { html, more } = made.rendered.at(-1) as DocumentRenderRequest;
		expect(html).not.toContain('PAN DBYPS6736R');
		expect(more?.[0]?.html).toContain('PAN DBYPS6736R');
	});

	it('locks in the builder, on save and for a new format by today’s rules', async () => {
		vi.useFakeTimers({ now: new Date('2027-01-02T05:00:00Z'), toFake: ['Date'] });
		try {
			const made = setup({ lineEntries: DATED });
			const view = await made.service.view();
			const spec = view.groups.flatMap((group) => group.documents).find((row) => row.doc === 'taxInvoice')?.spec;
			expect(spec?.blocks.find((block) => block.type === 'brand')?.lockedFields).toContain('pan');
			const standard = await made.service.one('dfm_taxInvoice_standard');
			await expect(
				made.service.update(
					'dfm_taxInvoice_standard',
					{ ...standard, blocks: noPan(standard.blocks) } as never,
					'adm_1',
				),
			).rejects.toMatchObject({
				response: {
					message: 'document_format_invalid',
					// With its field, so the builder's note names it.
					issues: [
						{
							path: 'blocks',
							message: 'locked_field_missing',
							code: 'locked_field_missing',
							params: { field: 'pan' },
						},
					],
				},
			});
			const blank = await made.service.create(
				{ doc: 'taxInvoice', name: 'Bare', from: 'blank' } as never,
				'adm_1',
			);
			expect(blank.blocks.find((block) => block.type === 'brand')?.fields).toContain('pan');
		} finally {
			vi.useRealTimers();
		}
	});

	it('locks none of the law’s lines in an older composition without the rules', async () => {
		const made = setup({ lineEntries: null });
		const created = await made.service.create({ doc: 'taxInvoice', name: 'Ours', from: 'ours' } as never, 'adm_1');
		expect(created.blocks.find((block) => block.type === 'brand')?.fields).not.toContain('pan');
		await made.service.renderActive('taxInvoice', invoice());
		expect(made.rendered).toHaveLength(1);
	});
});

describe('a statement’s PDF and Excel formats (§9)', () => {
	it('finds the active format of each output, saving ours first when one is missing', async () => {
		const pdfOnly = seedDocumentFormats().filter((row) => row.id !== 'dfm_profitAndLoss_excel');
		const made = setup({ formats: pdfOnly });
		const excel = await made.service.activeFormatOf('profitAndLoss', 'xlsx');
		expect(excel).toMatchObject({ id: 'dfm_profitAndLoss_excel', output: 'xlsx', active: true });
		expect(made.created.map((row) => row.id)).toEqual(['dfm_profitAndLoss_excel']);
		expect(made.repo.findActive).toHaveBeenCalledWith('profitAndLoss', 'xlsx');
		// A format saved before outputs existed is a PDF: nothing more to save for it.
		const legacy = seedDocumentFormats().map((row) => {
			if (row.id !== 'dfm_balanceSheet_standard') return row;
			const { output: _output, ...rest } = row;
			return rest as DocumentFormat;
		});
		const kept = setup({ formats: legacy });
		await kept.service.activeFormatOf('balanceSheet', 'pdf');
		expect(kept.created).toEqual([]);
	});

	it('makes a new layout as a PDF, or an Excel workbook for a statement only', async () => {
		const made = setup();
		const excel = await made.service.create(
			{ doc: 'balanceSheet', from: 'ours', name: 'Ours, Excel', output: 'xlsx' },
			'adm',
		);
		expect(excel).toMatchObject({ output: 'xlsx', active: false, blocks: ourBlocks('balanceSheet', 'xlsx') });
		const blank = await made.service.create(
			{ doc: 'plByLocation', from: 'blank', name: 'Bare', output: 'xlsx' },
			'adm',
		);
		expect(blank.blocks.map((block) => block.type)).toEqual(['sheetHeader', 'sheetHeadings', 'sheetRows']);
		expect((await made.service.create({ doc: 'taxInvoice', from: 'ours', name: 'A4' }, 'adm')).output).toBe('pdf');
		await expect(
			made.service.create({ doc: 'taxInvoice', from: 'ours', name: 'Sheet', output: 'xlsx' }, 'adm'),
		).rejects.toMatchObject({ response: { message: 'document_format_output_unknown' } });
		await expect(
			made.service.create({ doc: 'taxInvoice', from: 'ours', name: 'Sheet', output: 'xlsx' }, 'adm'),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('previews a statement’s format with the real statement, as HTML or the file itself', async () => {
		const made = setup();
		expect(await made.service.previewHtml('dfm_profitAndLoss_standard', null)).toBe('<statement pdf>');
		expect(await made.service.previewHtml('dfm_profitAndLoss_excel', null)).toBe('<statement xlsx>');
		expect(made.printer.preview).toHaveBeenLastCalledWith(
			'profitAndLoss',
			'xlsx',
			ourBlocks('profitAndLoss', 'xlsx'),
		);
		expect(await made.service.previewPdf('dfm_balanceSheet_excel', null)).toEqual({
			fileName: 'Saha Textile standard - pl.xlsx',
			contentType: 'xlsx',
			data: new Uint8Array([4]),
		});
		// A statement format saved before outputs existed previews as a PDF.
		const { output: _made, ...older } = seedDocumentFormats().find(
			(row) => row.id === 'dfm_profitAndLoss_standard',
		) as DocumentFormat;
		const legacy = setup({ formats: [{ ...older, id: 'dfm_pl' }] });
		expect(await legacy.service.previewHtml('dfm_pl', null)).toBe('<statement pdf>');
		expect((await legacy.service.previewPdf('dfm_pl', null)).fileName).toBe('Saha Textile standard - pl.pdf');
		// The statements' printer is part of the reports module: without it there is no preview.
		await expect(
			setup({ modules: 'none' }).service.previewHtml('dfm_profitAndLoss_standard', null),
		).rejects.toBeInstanceOf(ServiceUnavailableException);
		await expect(
			setup({ modules: 'empty' }).service.previewPdf('dfm_balanceSheet_standard', null),
		).rejects.toBeInstanceOf(ServiceUnavailableException);
	});

	it('sends a PDF preview to open and an Excel one to save', async () => {
		const formats = {
			previewPdf: vi
				.fn()
				.mockResolvedValueOnce({
					fileName: 'a/b.pdf',
					contentType: 'application/pdf',
					data: new Uint8Array([1]),
				})
				.mockResolvedValueOnce({
					fileName: 'P&L.xlsx',
					contentType: 'application/x',
					data: new Uint8Array([2]),
				}),
		};
		const sent: unknown[] = [];
		const reply = {
			header: (name: string, value: string) => (sent.push([name, value]), reply),
			send: (body: unknown) => (sent.push(body), reply),
		};
		const controller = new DocumentFormatsController(formats as never, {} as never);
		await controller.pdf('dfm_1', reply as never);
		await controller.draftPdf('dfm_1', { paper: 'a4', blocks: [] } as never, reply as never);
		expect(sent).toEqual([
			['Content-Type', 'application/pdf'],
			['Content-Disposition', 'inline; filename="ab.pdf"'],
			['Cache-Control', 'no-store'],
			Buffer.from([1]),
			['Content-Type', 'application/x'],
			['Content-Disposition', 'attachment; filename="PL.xlsx"'],
			['Cache-Control', 'no-store'],
			Buffer.from([2]),
		]);
	});
});

/**
 * "When a detail changes" (approved 31 Dec 2026): an old paper printed again has its own words, figures and signature, on
 * today's logo and layout.
 */
describe('the signature of an old paper printed again', () => {
	const signs = (format: DocumentFormat | undefined) =>
		format?.blocks.find((block) => block.type === 'signature') as DocumentBlock;
	/** A bill of supply's page: nothing on it names a moment, only its seller's details. */
	const page = async (made: ReturnType<typeof setup>, issuedAt: string | null, day?: string) => ({
		...previewDocument('purchaseReturnNote'),
		issuedAt: undefined,
		seller: await made.service.sellerOf({
			doc: 'purchaseReturnNote',
			id: issuedAt && 'prn_1',
			locationId: 'loc_mad',
			issuedAt,
			...(day ? { day } : {}),
		}),
	});

	it('signs each paper as on its own day, whichever paper it is', async () => {
		const made = setup({ kept: 'none' });
		await made.service.renderActive('purchaseReturnNote', await page(made, '2026-11-20T05:00:00.000Z'));
		expect(made.imageFor).toHaveBeenLastCalledWith(expect.anything(), '2026-11-20T05:00:00.000Z', null);
		// A leaf of a bill book typed in later signs as on the day it carries.
		await made.service.renderActive(
			'purchaseReturnNote',
			await page(made, '2026-11-20T05:00:00.000Z', '2026-11-02'),
		);
		expect(made.imageFor).toHaveBeenLastCalledWith(expect.anything(), '2026-11-02T18:29:59.999Z', null);
		// The moment the paper names itself goes first, and a plain page without details signs as the format does now.
		const own = { ...(await page(made, '2026-11-20T05:00:00.000Z')), issuedAt: '2026-11-21T05:00:00.000Z' };
		await made.service.renderActive('purchaseReturnNote', own);
		expect(made.imageFor).toHaveBeenLastCalledWith(expect.anything(), '2026-11-21T05:00:00.000Z', null);
		await made.service.renderActive('purchaseReturnNote', {
			...own,
			issuedAt: undefined,
			seller: { name: 'S', lines: [] },
		});
		expect(made.imageFor).toHaveBeenLastCalledWith(expect.anything(), undefined, null);
	});

	it('keeps it when another format is switched on, in the same step', async () => {
		const first = 'dfm_purchaseReturnNote_standard';
		const made = setup();
		const ours = made.store.get(first) as DocumentFormat;
		const stamp = { id: 'dsg_owner', from: '2026-11-01T00:00:00.000Z' };
		made.store.set(first, {
			...ours,
			blocks: ours.blocks.map((block) =>
				block.type === 'signature' ? { ...block, signatureId: stamp.id, signatureHistory: [stamp] } : block,
			),
		});
		const copy = await made.service.duplicate(first, 'usr_1');
		expect(signs(copy).signatureHistory?.[0]?.from).not.toBe(stamp.from);
		const { active, switchedOff } = await made.service.switchOn(copy.id, 'usr_1');
		expect(switchedOff?.id).toBe(first);
		expect(signs(active).signatureHistory).toEqual([stamp, { id: stamp.id, from: expect.any(String) }]);
		expect(signs(made.store.get(copy.id))).toEqual(signs(active));
		// Switched on again there is nothing to hand over.
		expect((await made.service.switchOn(copy.id, 'usr_1')).switchedOff).toBeNull();

		const clash = setup({ formats: [...made.store.values()], updateClash: true });
		await expect(clash.service.switchOn(first, 'usr_1')).rejects.toThrow('document_format_changed');
	});
});

describe('Preview as a location (§9b)', () => {
	it('fills the seller lines and the signature with the chosen location’s, else the default stock location’s', async () => {
		const made = setup();
		const seed = 'dfm_taxInvoice_standard';
		const blocks = ourBlocks('taxInvoice', 'pdf', TODAY_RULES);
		const html = await made.service.previewHtml(seed, { paper: 'a4', blocks, as: 'loc_aga' });
		expect(html).toContain('16DBYPS6736R1Z5');
		expect(made.imageFor).toHaveBeenLastCalledWith(blocks, undefined, 'dsg_aga');
		const home = await made.service.previewHtml(seed, null);
		expect(home).toContain('19DBYPS6736R1ZZ');
		expect(made.imageFor).toHaveBeenLastCalledWith(blocks, undefined, null);
		await made.service.previewPdf(seed, { paper: 'a4', blocks, as: 'loc_aga' });
		expect(made.rendered.at(-1)?.html).toContain('16DBYPS6736R1Z5');
		await made.service.previewPdf(seed, null);
		expect(made.rendered.at(-1)?.html).toContain('19DBYPS6736R1ZZ');
		// Without the signatures' files nothing is stamped.
		expect(await setup({ signatureFiles: false }).service.previewHtml(seed, null)).toContain('19DBYPS6736R1ZZ');
	});
});

describe('the Brand Kit’s logo for the gift card (face build, 11 Dec 2026)', () => {
	it('gives the full logo’s bytes and the shop’s name, or no bytes when there is no logo', async () => {
		expect(await setup({ logo: true }).service.brandLogo()).toEqual({ bytes: LOGO.data, shopName: 'Saha Textile' });
		expect(await setup().service.brandLogo()).toEqual({ bytes: null, shopName: 'Saha Textile' });
	});
});
