/**
 * Where an order line counts on the order globe (Insights › the order globe, owner-approved 2 Dec 2026).
 *
 * Every geographic figure uses where the order ships to: its delivery address, never the billing or invoice
 * address (owner, 2 Dec 2026: a foreign order often bills an Indian address for GST but ships abroad, and
 * must count abroad). An order with no delivery address (a counter sale) counts at the store it was sold from.
 * The postal-places reference (built from India Post's PIN directory and GeoNames) turns the postal code, or
 * else the city, into the State on the map, the city, and a position.
 */

/** Where an order ships to, as its address (or the store's) holds it. */
export interface InsightShipTo {
	/** ISO 3166-1 alpha-2, upper case. */
	country: string;
	postalCode: string | null;
	city: string | null;
	/** The subdivision code the address holds (`WB`, `CA`), without the country part. */
	subdivisionCode: string | null;
}

/** What the postal-places reference knows about a postal code or a city. */
export interface InsightPlaceFacts {
	/** The State's code on the map (`IN-WB`, `US-CA`, or a region's name where the map groups them). */
	state: string | null;
	city: string | null;
	/** The postal code's position, [longitude, latitude]; null when only the city is known. */
	at: [number, number] | null;
	/** The city's position. */
	cityAt: [number, number] | null;
}

/** The place a summary row counts at, at every level below its country. */
export interface InsightSalesPlace {
	state: string | null;
	city: string | null;
	/** The postal code as the reference keys it (`postalKey`). */
	postal: string | null;
	at: [number, number] | null;
	cityAt: [number, number] | null;
}

/** One postal code or city of the reference, as the loader stores it. */
export interface PostalPlace {
	kind: 'postal' | 'city';
	country: string;
	/** `postalKey` of the code; null for a city. */
	postalCode: string | null;
	/** `cityKey` of the city's name. */
	cityKey: string | null;
	city: string | null;
	state: string | null;
	lat: number;
	lon: number;
	/** A postal code's area (a post office's place); a city's population. */
	area: string | null;
	population: number | null;
	cityLat: number | null;
	cityLon: number | null;
}

/**
 * Each country's continent, as the map's continents file groups them (Natural Earth's continents; the
 * Maldives and the British Indian Ocean Territory in Asia, Mauritius, the Seychelles and Saint Helena in
 * Africa). scripts/geo/build-order-atlas.mjs writes the same grouping into the map files.
 */
const CONTINENT_COUNTRIES: Readonly<Record<string, string>> = {
	Africa: 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG ZA ZM ZW',
	Antarctica: 'AQ',
	Asia: 'AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE',
	Europe: 'AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA VA XK',
	'North America':
		'AG AI AW BB BL BM BS BZ CA CR CU CW DM DO GD GL GT HN HT JM KN KY LC MF MS MX NI PA PM PR SV SX TC TT UM US VC VG VI',
	Oceania: 'AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TO TV VU WF WS',
	'South America': 'AR BO BR CL CO EC FK GY PE PY SR UY VE',
};

const CONTINENT_OF = new Map(
	Object.entries(CONTINENT_COUNTRIES).flatMap(([continent, codes]) =>
		codes.split(' ').map((code) => [code, continent] as const),
	),
);

/** The continent a country (ISO alpha-2) counts in; null for a code the map does not hold. */
export function continentOf(country: string): string | null {
	return CONTINENT_OF.get(country.toUpperCase()) ?? null;
}

/**
 * A postal code as the reference keys it: upper case without spaces or dashes, cut to what the free data
 * holds where an address carries more (a UK or Irish code's outward part, Canada's first three characters,
 * a US ZIP's first five, the Netherlands' four digits).
 */
export function postalKey(country: string, code: string | null | undefined): string | null {
	const plain = (code ?? '').toUpperCase().replace(/[\s-]/g, '');
	if (!plain) return null;
	switch (country.toUpperCase()) {
		case 'US':
			return plain.slice(0, 5);
		case 'GB':
		case 'IM':
		case 'JE':
		case 'GG':
			return plain.length >= 5 ? plain.slice(0, -3) : plain;
		case 'CA':
		case 'IE':
			return plain.slice(0, 3);
		case 'NL':
			return plain.slice(0, 4);
		default:
			return plain;
	}
}

/** A city's name for matching: lower case, accents and punctuation dropped. */
export function cityKey(name: string | null | undefined): string | null {
	const key = (name ?? '')
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');
	return key || null;
}

/**
 * India's address forms use the newer ISO codes for four States; the map keeps Natural Earth's older ones.
 * A typed State becomes the map's code only when the reference does not know the postal code or the city.
 */
const MAP_STATE_ALIASES: Readonly<Record<string, string>> = {
	'IN-CG': 'IN-CT',
	'IN-UK': 'IN-UT',
	'IN-OD': 'IN-OR',
	'IN-TS': 'IN-TG',
};

/** The place a row counts at: the reference's facts, else what the address says. */
export function placeOf(shipTo: InsightShipTo, facts: InsightPlaceFacts | null): InsightSalesPlace {
	const sub = shipTo.subdivisionCode
		?.trim()
		.toUpperCase()
		.replace(/^[A-Z]{2}-/, '');
	const typedState = sub ? `${shipTo.country}-${sub}` : null;
	return {
		state: facts?.state ?? (typedState ? (MAP_STATE_ALIASES[typedState] ?? typedState) : null),
		city: facts?.city ?? (shipTo.city?.trim() || null),
		postal: postalKey(shipTo.country, shipTo.postalCode),
		at: facts?.at ?? null,
		cityAt: facts?.cityAt ?? null,
	};
}
