import type { DocumentBlock, DocumentIssuer } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { buildIssuer, issuerLines, issuerName, issuerSeller } from '../src/documents/document-issuers';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): a document's own details, from its location, that location's GST
 * registration and the company; the seller block's lines as its ticks ask.
 */

const LOCATION = {
	id: 'loc_aga',
	name: 'Agartala store',
	address: '12 Hari Ganga Basak Road\r\n\nNear the lake',
	city: 'Agartala',
	pin: '799001',
	stateCode: '16',
	phone: '+91 381 000 0000',
	email: 'agartala@saha-textile.test',
	jurisdiction: 'Agartala',
	shopsEstablishmentNo: 'TR/SE/0042',
	invoiceIdentity: 'location',
};
const REGISTRATION = {
	gstin: '16DBYPS6736R1Z5',
	stateCode: '16',
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
};
const SHOP = {
	legalName: 'Ananya Sen',
	tradeName: 'K.R. Marketing',
	gstin: '19DBYPS6736R1ZZ',
	address: '11/1A, K.B. Bose Road\nBarasat',
	city: 'Barasat',
	pin: '700124',
	phone: '+91 33 0000 0000',
	email: 'wecare@saha-textile.test',
};
const PROFILE = { legalName: 'Ananya Sen', tradeName: 'K.R. Marketing', pan: 'DBYPS6736R' };
const SIGNATURE = { id: 'dsg_1', name: 'Store manager', title: 'Manager' };
const AT = '2026-12-11T05:00:00.000Z';

const issuer = (input: Partial<Parameters<typeof buildIssuer>[0]> = {}) =>
	buildIssuer({
		location: LOCATION as never,
		registration: REGISTRATION as never,
		shop: SHOP as never,
		profile: PROFILE as never,
		brandName: 'Saha Textile',
		signature: SIGNATURE,
		asOf: AT,
		...input,
	});

describe('a document’s own details (§9b)', () => {
	it('takes the location’s address, contact and jurisdiction, its registration’s GSTIN, the company’s names', () => {
		expect(issuer()).toEqual({
			locationId: 'loc_aga',
			locationName: 'Agartala store',
			nameOnDocuments: 'location',
			legalName: 'Ananya Sen',
			tradeName: 'K.R. Marketing',
			addressLines: ['12 Hari Ganga Basak Road', 'Near the lake'],
			city: 'Agartala',
			pin: '799001',
			stateCode: '16',
			stateName: 'Tripura',
			gstin: '16DBYPS6736R1Z5',
			registeredName: 'Ananya Sen',
			phone: '+91 381 000 0000',
			email: 'agartala@saha-textile.test',
			jurisdiction: 'Agartala',
			shopsEstablishmentNo: 'TR/SE/0042',
			pan: 'DBYPS6736R',
			signature: SIGNATURE,
			asOf: AT,
		});
	});

	it('prints the company’s phone and email where the location has none, and no GSTIN for an unregistered location', () => {
		const plain = issuer({
			location: {
				...LOCATION,
				phone: '',
				email: '',
				jurisdiction: undefined,
				shopsEstablishmentNo: undefined,
				invoiceIdentity: undefined,
			} as never,
			registration: null,
			profile: { ...PROFILE, pan: null } as never,
		});
		expect(plain).toMatchObject({
			phone: '+91 33 0000 0000',
			email: 'wecare@saha-textile.test',
			gstin: null,
			jurisdiction: '',
			shopsEstablishmentNo: '',
			nameOnDocuments: 'company',
			stateCode: '16',
			// No PAN saved and no GSTIN of its own: the PAN inside the shop's GSTIN.
			pan: 'DBYPS6736R',
		});
		const bare = issuer({
			location: { ...LOCATION, phone: '', email: '' } as never,
			registration: null,
			shop: null,
			profile: null,
		});
		expect(bare).toMatchObject({
			phone: '',
			email: '',
			pan: null,
			legalName: 'Saha Textile',
			tradeName: 'Saha Textile',
		});
	});

	it('falls back to the shop details for a document that records no location', () => {
		const shopWide = issuer({ location: null, registration: null });
		expect(shopWide).toMatchObject({
			locationId: null,
			locationName: '',
			addressLines: ['11/1A, K.B. Bose Road', 'Barasat'],
			city: 'Barasat',
			pin: '700124',
			stateCode: '19',
			stateName: 'West Bengal',
			gstin: '19DBYPS6736R1ZZ',
			phone: '+91 33 0000 0000',
			jurisdiction: '',
		});
		// A registration's own State and names when nothing else gives them; a PAN read from its GSTIN.
		expect(
			issuer({
				location: null,
				shop: null,
				profile: null,
				registration: { ...REGISTRATION, legalName: 'A S' } as never,
			}),
		).toMatchObject({
			addressLines: [],
			city: '',
			pin: '',
			stateCode: '16',
			gstin: '16DBYPS6736R1Z5',
			legalName: 'A S',
			tradeName: 'K.R. Marketing',
			registeredName: 'A S',
			pan: 'DBYPS6736R',
		});
		// Nothing anywhere: the Brand Kit's name, no State.
		expect(
			issuer({
				location: null,
				shop: null,
				profile: null,
				registration: { ...REGISTRATION, legalName: '', tradeName: '' } as never,
			}),
		).toMatchObject({
			legalName: 'Saha Textile',
			tradeName: 'Saha Textile',
			stateCode: '16',
			registeredName: 'Saha Textile',
		});
		expect(issuer({ location: null, shop: null, profile: null, registration: null })).toMatchObject({
			stateCode: '',
			stateName: '',
			gstin: null,
			pan: null,
		});
	});
});

describe('the seller block’s lines (§9b)', () => {
	const block = (fields: string[], nameFrom?: 'location' | 'company'): DocumentBlock =>
		({
			id: 'brand',
			type: 'brand',
			hidden: false,
			fields,
			heading: '',
			text: '',
			sizes: {},
			nameFrom,
		}) as DocumentBlock;
	const ALL = [
		'logo',
		'legalName',
		'name',
		'address',
		'state',
		'gstin',
		'phone',
		'email',
		'shopsEstablishment',
		'pan',
	];
	const own: DocumentIssuer = { ...issuer(), registeredName: 'Ananya Sen (Tripura)' };

	it('names a location that prints its own name, unless the format keeps the company’s', () => {
		expect(issuerName(own, undefined)).toBe('Agartala store');
		expect(issuerName(own, 'location')).toBe('Agartala store');
		expect(issuerName(own, 'company')).toBe('K.R. Marketing');
		expect(issuerName({ ...own, nameOnDocuments: 'company' }, undefined)).toBe('K.R. Marketing');
		expect(issuerName({ ...own, locationName: '' }, 'location')).toBe('K.R. Marketing');
	});

	it('prints every ticked line: the legal name bold, the name under it, the address with its State, the GSTIN and more', () => {
		expect(issuerLines(block(ALL), own)).toEqual({
			bold: 'Ananya Sen',
			lines: [
				'Agartala store',
				'12 Hari Ganga Basak Road',
				'Near the lake',
				'Agartala, Tripura (16) 799001',
				'GSTIN 16DBYPS6736R1Z5 · Ananya Sen (Tripura)',
				'Shops & Establishment no. TR/SE/0042',
				'PAN DBYPS6736R',
			],
		});
	});

	it('leaves out what isn’t ticked, a name equal to the legal name, and empty facts', () => {
		// The name alone: it is the bold line. The State without the address: on its own line.
		expect(issuerLines(block(['name', 'state']), own)).toEqual({ bold: 'Agartala store', lines: ['Tripura (16)'] });
		expect(issuerLines(block(['address']), { ...own, stateName: '' })).toEqual({
			bold: '',
			lines: ['12 Hari Ganga Basak Road', 'Near the lake', 'Agartala, 799001'],
		});
		const same = {
			...own,
			nameOnDocuments: 'company' as const,
			tradeName: 'ananya sen',
			registeredName: 'ANANYA SEN',
		};
		expect(issuerLines(block(['legalName', 'name', 'gstin']), same)).toEqual({
			bold: 'Ananya Sen',
			lines: ['GSTIN 16DBYPS6736R1Z5'],
		});
		expect(
			issuerLines(block(['gstin', 'shopsEstablishment', 'pan']), {
				...own,
				gstin: null,
				shopsEstablishmentNo: '',
				pan: null,
				registeredName: '',
			}),
		).toEqual({ bold: '', lines: [] });
		expect(issuerLines(block(['address']), { ...own, city: '', pin: '', stateName: '' }).lines).toEqual([
			'12 Hari Ganga Basak Road',
			'Near the lake',
		]);
	});

	it('says under the legal name what the company was called before, where that day’s rules print it', () => {
		const renamed = issuer({ formerNames: ['New Looms Pvt Ltd', 'Old Looms Pvt Ltd'] });
		expect(renamed.formerNames).toEqual(['New Looms Pvt Ltd', 'Old Looms Pvt Ltd']);
		const line = 'formerly New Looms Pvt Ltd, Old Looms Pvt Ltd';
		expect(issuerLines(block(['legalName', 'name']), renamed).lines).toEqual([line, 'Agartala store']);
		// Beside another name than the company's it would say something untrue.
		expect(issuerLines(block(['name']), renamed)).toEqual({ bold: 'Agartala store', lines: [] });
		expect(issuerSeller(renamed).lines[0]).toBe(line);
		expect(issuer({ formerNames: [] })).not.toHaveProperty('formerNames');
	});

	it('gives the renderer the legal name, the lines formats made before §9b print, and the details', () => {
		expect(issuerSeller(own)).toEqual({
			name: 'Ananya Sen',
			lines: [
				'K.R. Marketing',
				'12 Hari Ganga Basak Road',
				'Near the lake',
				'Agartala, Tripura 799001',
				'GSTIN 16DBYPS6736R1Z5',
			],
			phone: '+91 381 000 0000',
			email: 'agartala@saha-textile.test',
			issuer: own,
		});
		expect(
			issuerSeller({
				...own,
				tradeName: 'ANANYA SEN',
				addressLines: [],
				city: '',
				pin: '',
				stateName: '',
				gstin: null,
			}).lines,
		).toEqual([]);
	});
});
