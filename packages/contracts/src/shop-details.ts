import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { gstStateName, panFromGstin } from './gst';

/**
 * Settings › Shop details (purchases brief revision 3, R3-1; owner round 2026-11-18): how the
 * shop names itself on business documents. Purchase orders print it now; debit notes, delivery
 * challans and tax invoices will. Names and addresses are printed as typed, never translated.
 *
 * One record for the shop, of which only the phone and the email are typed here ("When a detail changes", approved
 * 31 Dec 2026): the names come from Settings › Company, the GSTIN from the home registration and the address from the
 * principal place of business, each as it is at the moment of reading (core `shopDetailsNow`). Its GSTIN's State is the
 * home State for purchase tax (CGST + SGST from suppliers in the same State, IGST from others). Until a GSTIN is saved
 * there is no home State: nothing assumes one, and purchase tax waits for the GSTIN (audit MC-05).
 */
export const ShopDetails = z.object({
	legalName: z.string().trim().max(200).default(''),
	tradeName: z.string().trim().max(200).default(''),
	gstin: z.string().trim().max(15).nullable().default(null),
	/** The company's PAN, where Settings › Company has one. */
	pan: z.string().nullable().optional(),
	/** The principal place of business, as on the registration; several lines allowed. */
	address: z.string().trim().max(400).default(''),
	city: z.string().trim().max(100).default(''),
	pin: z.string().trim().max(6).default(''),
	phone: z.string().trim().max(30).default(''),
	email: z.string().trim().max(200).default(''),
	/** The home registration, and the location that is the principal place of business. */
	registrationId: Id.nullable().optional(),
	locationId: Id.nullable().optional(),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type ShopDetails = z.infer<typeof ShopDetails>;

export const EMPTY_SHOP_DETAILS: ShopDetails = ShopDetails.parse({});

/** An Indian phone as printed on a document: digits, spaces, +, -, brackets; 8–15 digits in all. */
const DocumentPhone = z
	.string()
	.trim()
	.max(30)
	.refine((value) => value === '' || /^[+\d][\d\s()-]*$/.test(value), { message: 'phone_shape' })
	.refine(
		(value) => {
			const digits = value.replace(/\D/g, '').length;
			return value === '' || (digits >= 8 && digits <= 15);
		},
		{ message: 'phone_shape' },
	);

const DocumentEmail = z
	.string()
	.trim()
	.max(200)
	.refine((value) => value === '' || z.email().safeParse(value).success, { message: 'email_shape' });

/**
 * A save from X04: what is typed there and nowhere else; either may be empty. `expectedUpdatedAt` is the copy the
 * editor read: a save over a newer copy is refused with who saved it and when.
 */
export const ShopDetailsWrite = z.object({
	phone: DocumentPhone.default(''),
	email: DocumentEmail.default(''),
	expectedUpdatedAt: IsoDateTime.nullable().default(null),
});
export type ShopDetailsWrite = z.infer<typeof ShopDetailsWrite>;

/** The fields X04 lists as missing while the places they are typed in don't have them. */
export const SHOP_DETAILS_REQUIRED = ['gstin', 'legalName', 'address', 'city', 'pin'] as const;
export type ShopDetailsRequiredField = (typeof SHOP_DETAILS_REQUIRED)[number];

/** X04 / X04D as one reader sees it: the record, what is read from the GSTIN, and whether they may change it. */
export const ShopDetailsView = ShopDetails.extend({
	stateCode: z.string().nullable(),
	stateName: z.string().nullable(),
	pan: z.string().nullable(),
	/** The State purchase tax is worked out from: the GSTIN's; null while none is saved (MC-05). */
	homeStateCode: z.string().nullable(),
	homeStateName: z.string().nullable(),
	missing: z.array(z.enum(SHOP_DETAILS_REQUIRED)),
	canEdit: z.boolean(),
	updatedByName: z.string().nullable(),
	/** The Brand Kit's full logo and shop name: shown on the page, changed in the Brand Kit. */
	logoUrl: z.string().nullable(),
	brandShopName: z.string(),
});
export type ShopDetailsView = z.infer<typeof ShopDetailsView>;

/**
 * X04B: a GSTIN typed for the home registration, checked by the server (the admin cannot load this package's code),
 * and, when it reads, what it would change: the State and the suppliers whose tax type moves.
 */
export const ShopDetailsImpact = z.object({
	/** Null when the GSTIN reads; otherwise why not (the right last character for a wrong check digit). */
	problem: z.enum(['shape', 'state', 'check_digit']).nullable(),
	expectedLastCharacter: z.string().nullable(),
	pan: z.string().nullable(),
	/** The home State before the change; null while no GSTIN is saved (a first GSTIN sets it). */
	stateFrom: z.object({ code: z.string(), name: z.string() }).nullable(),
	stateTo: z.object({ code: z.string(), name: z.string() }).nullable(),
	stateChanges: z.boolean(),
	/** Suppliers whose bills move from IGST to CGST + SGST (now in the shop's State). */
	toIntraState: z.array(z.object({ id: Id, name: z.string() })),
	/** Suppliers whose bills move from CGST + SGST to IGST. */
	toInterState: z.array(z.object({ id: Id, name: z.string() })),
});
export type ShopDetailsImpact = z.infer<typeof ShopDetailsImpact>;

/** The shop as one document prints it: kept on a purchase order when it is sent, so its PDF never changes. */
export const ShopOnDocument = z.object({
	legalName: z.string(),
	tradeName: z.string(),
	gstin: z.string().nullable(),
	addressLines: z.array(z.string()),
	phone: z.string(),
	email: z.string(),
});
export type ShopOnDocument = z.infer<typeof ShopOnDocument>;

/**
 * The home State for purchase tax: the saved GSTIN's. Null while no GSTIN (or none whose State code is known) is
 * saved: a State is never assumed (owner lock 2026-12-12, audit MC-05); callers that need one refuse in words.
 */
export function homeGstStateOf(details: Pick<ShopDetails, 'gstin'> | null): string | null {
	const state = details?.gstin?.trim().slice(0, 2) ?? '';
	return gstStateName(state) ? state : null;
}

/** Which required fields are still empty. */
export function shopDetailsMissing(details: ShopDetails): ShopDetailsRequiredField[] {
	return SHOP_DETAILS_REQUIRED.filter((field) => !details[field]);
}

/**
 * The lines a document prints for the shop. The legal name falls back to the Brand Kit's shop
 * name while shop details are not filled in; the trade name only when it differs.
 */
export function shopOnDocument(details: ShopDetails, brandShopName: string): ShopOnDocument {
	const stateName = details.gstin ? gstStateName(details.gstin.slice(0, 2)) : null;
	const place = [details.city, [stateName, details.pin].filter(Boolean).join(' ')].filter(Boolean).join(', ');
	return {
		legalName: details.legalName || brandShopName,
		tradeName:
			details.tradeName && details.tradeName.toLowerCase() !== details.legalName.toLowerCase()
				? details.tradeName
				: '',
		gstin: details.gstin,
		addressLines: [
			...details.address
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean),
			place,
		].filter(Boolean),
		phone: details.phone,
		email: details.email,
	};
}

/** The PAN typed in Settings › Company, else the one inside the GSTIN, or null. */
export function shopPan(details: Pick<ShopDetails, 'gstin' | 'pan'>): string | null {
	return details.pan || (details.gstin ? panFromGstin(details.gstin) : null);
}
