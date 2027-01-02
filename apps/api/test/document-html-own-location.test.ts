import type { DocumentBlock, DocumentIssuer } from '@saha-textile/contracts';
import { ourBlocks } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import type { DocumentData } from '../src/documents/document-data';
import { documentHtml } from '../src/documents/document-html';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026) on the page: the seller block's lines from the document's own
 * location, the location's signatory under the signature, and its jurisdiction in the footer.
 */

const brand = { logoSrc: null, themeColor: null, fontFaces: '' };
const block = (
	type: DocumentBlock['type'],
	fields: string[] = [],
	over: Partial<DocumentBlock> = {},
): DocumentBlock => ({
	id: `${type}-x`,
	type,
	hidden: false,
	fields,
	heading: '',
	text: '',
	sizes: {},
	...over,
});
const ISSUER: DocumentIssuer = {
	locationId: 'loc_aga',
	locationName: 'Agartala store',
	nameOnDocuments: 'location',
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
	addressLines: ['12 Hari Ganga Basak Road'],
	city: 'Agartala',
	pin: '799001',
	stateCode: '16',
	stateName: 'Tripura',
	gstin: '16DBYPS6736R1Z5',
	registeredName: 'Ananya Sen',
	phone: '+91 381 000 0000',
	email: 'agartala@saha-textile.test',
	jurisdiction: 'Agartala',
	shopsEstablishmentNo: '',
	pan: 'DBYPS6736R',
	signature: { id: 'dsg_aga', name: 'Rina Das', title: 'Store manager' },
	asOf: '2026-12-11T05:00:00.000Z',
};
const data = (issuer: DocumentIssuer | undefined): DocumentData => ({
	doc: 'taxInvoice',
	title: 'Tax invoice',
	number: 'TI/26-27/000003',
	date: '11 Dec 2026',
	seller: { name: 'Ananya Sen', lines: ['Barasat'], ...(issuer ? { issuer } : {}) },
	values: {},
	parties: {},
});
const page = (blocks: DocumentBlock[], issuer: DocumentIssuer | null = ISSUER) =>
	documentHtml({ name: 'Plain', paper: 'a4', blocks }, data(issuer ?? undefined), brand, {});

describe('a document’s own location on the page (§9b)', () => {
	it('prints the seller lines its block ticks, bold only when a name is ticked', () => {
		const named = page([block('brand', ['legalName', 'name', 'address', 'state', 'gstin', 'phone'])]);
		expect(named).toContain('<div class="dz-seller"><b>Ananya Sen</b><div>Agartala store</div>');
		expect(named).toContain('<div>Agartala, Tripura (16) 799001</div><div>GSTIN 16DBYPS6736R1Z5</div>');
		const unnamed = page([block('brand', ['address'])]);
		expect(unnamed).toContain('<div class="dz-seller"><div>12 Hari Ganga Basak Road</div>');
		expect(unnamed).not.toContain('<b>');
	});

	it.each(['taxInvoice', 'deliveryChallan', 'supplementaryInvoice', 'stockOutNote'] as const)(
		'names the supplier as registered, then the trade name that differs from it: %s, standard format',
		(doc) => {
			const shop = {
				...ISSUER,
				nameOnDocuments: 'trade',
				legalName: 'K.R. Marketing',
				tradeName: 'Saha Textile',
			};
			const paper = (issuer: DocumentIssuer) =>
				documentHtml(
					{ name: 'Standard', paper: 'a4', blocks: ourBlocks(doc) },
					{ ...data(issuer), doc },
					brand,
					{},
				);
			expect(paper(shop as DocumentIssuer)).toContain(
				'<div class="dz-seller"><b>K.R. Marketing</b><div>Saha Textile</div><div>12 Hari Ganga Basak Road</div>',
			);
			// The same name twice is one line.
			expect(paper({ ...shop, tradeName: 'K.R. Marketing' } as DocumentIssuer)).toContain(
				'<div class="dz-seller"><b>K.R. Marketing</b><div>12 Hari Ganga Basak Road</div>',
			);
		},
	);

	it('names the location’s own signatory under the signature, else the format’s', () => {
		const signed = page([
			block('signature', ['signature'], { signatoryName: 'Owner', signatoryTitle: 'Proprietor' }),
		]);
		expect(signed).toContain('<span class="dz-sign-who">Rina Das · Store manager</span>');
		const formats = page(
			[block('signature', ['signature'], { signatoryName: 'Owner', signatoryTitle: 'Proprietor' })],
			{ ...ISSUER, signature: null },
		);
		expect(formats).toContain('<span class="dz-sign-who">Owner · Proprietor</span>');
	});

	it('prints the location’s jurisdiction when the footer ticks it and the location has one', () => {
		expect(page([block('footer', ['jurisdiction'])])).toContain('<span>Subject to Agartala jurisdiction</span>');
		expect(page([block('footer', ['jurisdiction'])], { ...ISSUER, jurisdiction: '' })).not.toContain('Subject to');
		expect(page([block('footer', ['jurisdiction'])], null)).not.toContain('Subject to');
		expect(page([block('footer', ['formatName'])])).not.toContain('Subject to');
	});
});
