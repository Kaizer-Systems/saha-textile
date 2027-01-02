import {
	gstStateName,
	panFromGstin,
	type CompanyProfile,
	type DocumentBlock,
	type DocumentIssuer,
	type GstRegistration,
	type Location,
	type ShopDetails,
} from '@saha-textile/contracts';

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): a document's own details, from its location, that location's GST
 * registration and the company. A location without its own phone or email prints the company's (Settings › Shop
 * details); a document that records no location prints the default stock location's, as before.
 */
export function buildIssuer(input: {
	location: Location | null;
	registration: GstRegistration | null;
	shop: ShopDetails | null;
	profile: CompanyProfile | null;
	brandName: string;
	signature: { id: string; name: string; title: string } | null;
	/** What the law has printed beside the company's name that day: the names it had before. */
	formerNames?: readonly string[];
	asOf: string;
}): DocumentIssuer {
	const { location, registration, shop, profile } = input;
	const legalName = profile?.legalName || shop?.legalName || registration?.legalName || input.brandName;
	const tradeName = profile?.tradeName || shop?.tradeName || registration?.tradeName || legalName;
	const lines = (text: string) =>
		text
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
	const stateCode = location?.stateCode ?? registration?.stateCode ?? shop?.gstin?.slice(0, 2) ?? '';
	const gstin = registration?.gstin ?? (location ? null : (shop?.gstin ?? null));
	return {
		locationId: location?.id ?? null,
		locationName: location?.name ?? '',
		nameOnDocuments: location?.invoiceIdentity ?? 'company',
		legalName,
		...(input.formerNames?.length ? { formerNames: [...input.formerNames] } : {}),
		tradeName,
		addressLines: lines(location ? location.address : (shop?.address ?? '')),
		city: location ? location.city : (shop?.city ?? ''),
		pin: location ? location.pin : (shop?.pin ?? ''),
		stateCode,
		stateName: gstStateName(stateCode) ?? '',
		gstin,
		registeredName: registration?.legalName || legalName,
		phone: location?.phone || shop?.phone || '',
		email: location?.email || shop?.email || '',
		jurisdiction: location?.jurisdiction ?? '',
		shopsEstablishmentNo: location?.shopsEstablishmentNo ?? '',
		pan: profile?.pan ?? (gstin ? panFromGstin(gstin) : shop?.gstin ? panFromGstin(shop.gstin) : null),
		signature: input.signature,
		asOf: input.asOf,
	};
}

/** The fields the seller block may tick (§9b), each line filled from its source when the document prints. */
export const SELLER_LINES = [
	'legalName',
	'name',
	'address',
	'state',
	'gstin',
	'phone',
	'email',
	'shopsEstablishment',
	'pan',
] as const;

/** The name line: the location's own name when the location says so (and the format follows it), else the company's. */
export function issuerName(issuer: DocumentIssuer, from: DocumentBlock['nameFrom']): string {
	return (from ?? 'location') === 'location' && issuer.nameOnDocuments === 'location' && issuer.locationName
		? issuer.locationName
		: issuer.tradeName;
}

/** The line under the legal name that says what the company was called before; none when it prints none that day. */
const formerly = ({ formerNames }: DocumentIssuer): string[] =>
	formerNames?.length ? [`formerly ${formerNames.join(', ')}`] : [];

/**
 * The seller block's printed lines as its ticks ask: the legal name (bold) and the one it had before, the name, the address with the city,
 * State and PIN, the GSTIN (with the registered name when it differs), the Shops & Establishment number and the PAN.
 * Phone and email are drawn by the block's contact line.
 */
export function issuerLines(block: DocumentBlock, issuer: DocumentIssuer): { bold: string; lines: string[] } {
	const has = (field: string) => block.fields.includes(field);
	const name = issuerName(issuer, block.nameFrom);
	const nameLine = has('name') && name.toLowerCase() !== issuer.legalName.toLowerCase() ? name : '';
	const bold = has('legalName') ? issuer.legalName : has('name') ? name : '';
	const state = has('state') && issuer.stateName ? `${issuer.stateName} (${issuer.stateCode})` : '';
	const place = has('address')
		? [issuer.city, [state, issuer.pin].filter(Boolean).join(' ')].filter(Boolean).join(', ')
		: state;
	const registered =
		issuer.registeredName && issuer.registeredName.toLowerCase() !== issuer.legalName.toLowerCase()
			? ` · ${issuer.registeredName}`
			: '';
	const lines = [
		...(has('legalName') ? [...formerly(issuer), nameLine] : []),
		...(has('address') ? issuer.addressLines : []),
		place,
		has('gstin') && issuer.gstin ? `GSTIN ${issuer.gstin}${registered}` : '',
		has('shopsEstablishment') && issuer.shopsEstablishmentNo
			? `Shops & Establishment no. ${issuer.shopsEstablishmentNo}`
			: '',
		has('pan') && issuer.pan ? `PAN ${issuer.pan}` : '',
	].filter(Boolean);
	return { bold, lines };
}

/** A document's seller as the renderer reads it: the legal name and the lines (formats saved before §9b), and the details. */
export function issuerSeller(issuer: DocumentIssuer): {
	name: string;
	lines: string[];
	phone: string;
	email: string;
	issuer: DocumentIssuer;
} {
	const place = [issuer.city, [issuer.stateName, issuer.pin].filter(Boolean).join(' ')].filter(Boolean).join(', ');
	return {
		name: issuer.legalName,
		lines: [
			...formerly(issuer),
			...(issuer.tradeName.toLowerCase() !== issuer.legalName.toLowerCase() ? [issuer.tradeName] : []),
			...issuer.addressLines,
			place,
			...(issuer.gstin ? [`GSTIN ${issuer.gstin}`] : []),
		].filter(Boolean),
		phone: issuer.phone,
		email: issuer.email,
		issuer,
	};
}
