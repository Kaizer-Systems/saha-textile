/**
 * The sandbox's demo orders, planned (portal brief 16.5, owner-approved 3 Dec 2026): about 600 orders from
 * October 2025 to November 2026, heavier in the Puja season; about 85% to 20 Indian States with real PIN codes and
 * 15% abroad (United States, United Kingdom, UAE, Singapore, Canada), a third of those billed to an Indian GST
 * address; UPI, card and bank transfer in rupees, PayPal's test mode abroad and a few business orders on account;
 * about 70% delivered, 10% shipped, 8% open, 7% cancelled and 5% returned.
 *
 * Pure and deterministic: the same seed gives the same plan, so a rebuilt sandbox tells the same story. Which
 * customer and which products an order takes are kept as fractions here and turned into ids by the run against
 * whatever the demo data holds.
 */

/** The months the orders fall in (India time); every step of every order happens inside them. */
export const DEMO_ORDERS_WINDOW = { from: '2025-10-01', to: '2026-11-30' } as const;
export const DEMO_ORDERS_DEFAULT_COUNT = 600;
export const DEMO_ORDERS_DEFAULT_SEED = 20251001;

const IST_MS = (5 * 60 + 30) * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export type DemoPayment = 'upi' | 'card' | 'bankTransfer' | 'onAccount' | 'paypal';
export type DemoOutcome = 'delivered' | 'shipped' | 'open' | 'cancelled' | 'returned';
export type DemoStep =
	| 'create'
	| 'requestPayment'
	| 'checkPayment'
	| 'process'
	| 'pack'
	| 'ship'
	| 'deliver'
	| 'returnAsked'
	| 'returnReceived'
	| 'returnRefunded'
	| 'cancel'
	| 'settleOnAccount';

export interface DemoPlace {
	city: string;
	state: string;
	subdivisionCode: string;
	postalCode: string;
	street: string;
}

export interface DemoOrderPlan {
	/** 1-based, in date order. */
	n: number;
	market: 'india' | 'abroad';
	countryCode: string;
	currency: string;
	place: DemoPlace;
	/** House or flat number for the delivery line. */
	house: number;
	/**
	 * Abroad only: the Indian address the GST invoice goes to. The shop exports nothing (exports off, invoiced in
	 * India), so every foreign order needs one; a third give it at checkout, the rest are added by staff before packing.
	 */
	indianInvoice: DemoPlace | null;
	invoiceAtCheckout: boolean;
	/** Fraction in [0, 1): which demo customer buys (repeat buyers come back through `repeatOf`). */
	buyer: number;
	/** A business buyer on account: which of the demo businesses, else null. */
	business: number | null;
	/** One fraction per line in [0, 1): which product; with its quantity. */
	lines: Array<{ pick: number; quantity: number }>;
	payment: DemoPayment;
	outcome: DemoOutcome;
	/** Each step at its moment, in order. */
	steps: Array<{ step: DemoStep; at: string }>;
}

/** A small, fast, seedable generator (mulberry32): the same seed, the same numbers, on every machine. */
export function seededRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** One of `items` by weight, with a number in [0, 1). */
export function weighted<T>(items: ReadonlyArray<readonly [T, number]>, r: number): T {
	const total = items.reduce((sum, [, weight]) => sum + weight, 0);
	let left = r * total;
	for (const [item, weight] of items) {
		left -= weight;
		if (left < 0) return item;
	}
	return (items.at(-1) as readonly [T, number])[0];
}

interface Region {
	state: string;
	subdivisionCode: string;
	weight: number;
	/** City, real PIN or postal codes, and a street there. */
	places: ReadonlyArray<readonly [string, readonly string[], string]>;
}

/** 20 States and Union Territories, weighted towards the shop's own Bengal and the cities that buy most. */
export const INDIA_REGIONS: readonly Region[] = [
	{
		state: 'West Bengal',
		subdivisionCode: 'WB',
		weight: 30,
		places: [
			['Kolkata', ['700016', '700019', '700026', '700029', '700064', '700091', '700001'], 'Lake Road'],
			['Howrah', ['711101'], 'Grand Trunk Road'],
			['Siliguri', ['734001'], 'Hill Cart Road'],
			['Durgapur', ['713201'], 'City Centre'],
			['Barasat', ['700124'], 'Jessore Road'],
		],
	},
	{
		state: 'Maharashtra',
		subdivisionCode: 'MH',
		weight: 9,
		places: [
			['Mumbai', ['400001', '400050', '400076'], 'Hill Road'],
			['Pune', ['411001', '411038'], 'Karve Road'],
			['Nagpur', ['440001'], 'Sitabuldi Main Road'],
		],
	},
	{
		state: 'Karnataka',
		subdivisionCode: 'KA',
		weight: 8,
		places: [
			['Bengaluru', ['560001', '560034', '560066'], 'Residency Road'],
			['Mysuru', ['570001'], 'Sayyaji Rao Road'],
		],
	},
	{
		state: 'Delhi',
		subdivisionCode: 'DL',
		weight: 8,
		places: [['New Delhi', ['110001', '110017', '110024', '110085'], 'Chittaranjan Park Road']],
	},
	{
		state: 'Tamil Nadu',
		subdivisionCode: 'TN',
		weight: 5,
		places: [
			['Chennai', ['600001', '600017', '600040'], 'Usman Road'],
			['Coimbatore', ['641001'], 'Oppanakara Street'],
		],
	},
	{
		state: 'Telangana',
		subdivisionCode: 'TG',
		weight: 5,
		places: [['Hyderabad', ['500001', '500034', '500081'], 'Road No. 12']],
	},
	{
		state: 'Uttar Pradesh',
		subdivisionCode: 'UP',
		weight: 5,
		places: [
			['Lucknow', ['226001', '226010'], 'Hazratganj'],
			['Varanasi', ['221001'], 'Godowlia Road'],
			['Noida', ['201301'], 'Sector 18 Road'],
		],
	},
	{
		state: 'Odisha',
		subdivisionCode: 'OR',
		weight: 4,
		places: [
			['Bhubaneswar', ['751001'], 'Janpath'],
			['Cuttack', ['753001'], 'Buxi Bazaar'],
		],
	},
	{
		state: 'Assam',
		subdivisionCode: 'AS',
		weight: 4,
		places: [
			['Guwahati', ['781001', '781006'], 'GS Road'],
			['Silchar', ['788001'], 'Central Road'],
		],
	},
	{
		state: 'Bihar',
		subdivisionCode: 'BR',
		weight: 3,
		places: [
			['Patna', ['800001'], 'Fraser Road'],
			['Bhagalpur', ['812001'], 'Station Road'],
		],
	},
	{
		state: 'Jharkhand',
		subdivisionCode: 'JH',
		weight: 3,
		places: [
			['Ranchi', ['834001'], 'Main Road'],
			['Jamshedpur', ['831001'], 'Bistupur Main Road'],
		],
	},
	{
		state: 'Tripura',
		subdivisionCode: 'TR',
		weight: 3,
		places: [['Agartala', ['799003', '799006'], 'Hari Ganga Basak Road']],
	},
	{
		state: 'Gujarat',
		subdivisionCode: 'GJ',
		weight: 2,
		places: [
			['Ahmedabad', ['380001', '380015'], 'CG Road'],
			['Surat', ['395001'], 'Ring Road'],
		],
	},
	{
		state: 'Rajasthan',
		subdivisionCode: 'RJ',
		weight: 2,
		places: [
			['Jaipur', ['302001'], 'MI Road'],
			['Udaipur', ['313001'], 'Lake Palace Road'],
		],
	},
	{
		state: 'Madhya Pradesh',
		subdivisionCode: 'MP',
		weight: 2,
		places: [
			['Bhopal', ['462001'], 'Hamidia Road'],
			['Indore', ['452001'], 'MG Road'],
		],
	},
	{
		state: 'Kerala',
		subdivisionCode: 'KL',
		weight: 2,
		places: [
			['Kochi', ['682011'], 'MG Road'],
			['Thiruvananthapuram', ['695001'], 'MG Road'],
		],
	},
	{
		state: 'Punjab',
		subdivisionCode: 'PB',
		weight: 1,
		places: [
			['Ludhiana', ['141001'], 'Ferozepur Road'],
			['Amritsar', ['143001'], 'Lawrence Road'],
		],
	},
	{
		state: 'Haryana',
		subdivisionCode: 'HR',
		weight: 2,
		places: [['Gurugram', ['122001', '122002'], 'Sohna Road']],
	},
	{
		state: 'Andhra Pradesh',
		subdivisionCode: 'AP',
		weight: 1,
		places: [
			['Visakhapatnam', ['530001'], 'Beach Road'],
			['Vijayawada', ['520001'], 'MG Road'],
		],
	},
	{
		state: 'Meghalaya',
		subdivisionCode: 'ML',
		weight: 1,
		places: [['Shillong', ['793001'], 'Police Bazar']],
	},
];

interface Country {
	countryCode: string;
	currency: string;
	weight: number;
	places: ReadonlyArray<readonly [string, string, string, string, string]>;
}

/**
 * Abroad: city, State or region, its code (as the shop's country list has it; Singapore has none), a real postal
 * code (the UAE publishes none) and a street there.
 */
export const ABROAD_COUNTRIES: readonly Country[] = [
	{
		countryCode: 'US',
		currency: 'USD',
		weight: 40,
		places: [
			['New York', 'New York', 'NY', '10118', 'Fifth Avenue'],
			['Edison', 'New Jersey', 'NJ', '08817', 'Oak Tree Road'],
			['Jersey City', 'New Jersey', 'NJ', '07306', 'Newark Avenue'],
			['Fremont', 'California', 'CA', '94538', 'Fremont Boulevard'],
			['Houston', 'Texas', 'TX', '77036', 'Hillcroft Avenue'],
			['Chicago', 'Illinois', 'IL', '60659', 'Devon Avenue'],
		],
	},
	{
		countryCode: 'GB',
		currency: 'GBP',
		weight: 22,
		places: [
			['London', 'City of London', 'LND', 'EC1A 1BB', 'St Martin’s Le Grand'],
			['London', 'Westminster', 'WSM', 'SW1A 1AA', 'The Mall'],
			['Manchester', 'Manchester', 'MAN', 'M1 1AE', 'Oldham Street'],
			['Birmingham', 'Birmingham', 'BIR', 'B33 8TH', 'Stechford Road'],
			['Croydon', 'Croydon', 'CRY', 'CR2 6XH', 'Brighton Road'],
		],
	},
	{
		countryCode: 'AE',
		currency: 'AED',
		weight: 14,
		places: [
			['Dubai', 'Dubai', 'DU', '00000', 'Al Fahidi Street'],
			['Abu Dhabi', 'Abu Dhabi', 'AZ', '00000', 'Hamdan Street'],
			['Sharjah', 'Sharjah', 'SH', '00000', 'Al Wahda Street'],
		],
	},
	{
		countryCode: 'SG',
		currency: 'SGD',
		weight: 12,
		places: [
			['Singapore', 'Singapore', '', '207704', 'Syed Alwi Road'],
			['Singapore', 'Singapore', '', '238801', 'Orchard Turn'],
			['Singapore', 'Singapore', '', '018956', 'Bayfront Avenue'],
		],
	},
	{
		countryCode: 'CA',
		currency: 'CAD',
		weight: 12,
		places: [
			['Toronto', 'Ontario', 'ON', 'M5V 3L9', 'Bremner Boulevard'],
			['Brampton', 'Ontario', 'ON', 'L6Y 4R2', 'Wellington Street West'],
			['Mississauga', 'Ontario', 'ON', 'L5B 2C9', 'City Centre Drive'],
			['Vancouver', 'British Columbia', 'BC', 'V5Y 1V4', 'West 12th Avenue'],
			['Surrey', 'British Columbia', 'BC', 'V3T 1V8', '104 Avenue'],
		],
	},
];

const isoDay = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const dayStart = (day: string) => Date.parse(`${day}T00:00:00.000Z`) - IST_MS;

/**
 * How busy a day is. Durga Puja, Lakshmi Puja and Kali Puja with Diwali are the shop's season (the tail of 2025's
 * in October, all of 2026's from mid-September), weddings run from mid-November to February, and Poila Baisakh
 * brings April's new clothes; Sundays are a little busier, and the shop grows through the year.
 */
export function dayWeight(day: string): number {
	const md = day.slice(5);
	const [from, to] = [DEMO_ORDERS_WINDOW.from, DEMO_ORDERS_WINDOW.to].map(dayStart) as [number, number];
	const growth = 1 + (0.35 * (dayStart(day) - from)) / (to - from);
	const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0 ? 1.2 : 1;
	let season = 1;
	if ((day >= '2025-10-01' && day <= '2025-10-22') || (day >= '2026-09-20' && day <= '2026-11-09')) season = 3;
	else if (md >= '11-15' || md <= '02-15') season = 1.4;
	else if (md >= '04-08' && md <= '04-15') season = 1.8;
	return growth * sunday * season;
}

const pick = <T>(list: readonly T[], r: number): T => list[Math.floor(r * list.length)] as T;

function indiaPlace(r: () => number): DemoPlace {
	const region = weighted(
		INDIA_REGIONS.map((item) => [item, item.weight] as const),
		r(),
	);
	const [city, pins, street] = pick(region.places, r());
	return { city, state: region.state, subdivisionCode: region.subdivisionCode, postalCode: pick(pins, r()), street };
}

/**
 * The plan: `count` orders spread over the window by `dayWeight`, each with where it goes, who buys, what, how it
 * is paid and where it ends up, and the moment of every step. The newest orders are the open and shipped ones; the
 * cancelled and returned are spread through the year. Every step falls before the window ends.
 */
export function planDemoOrders(count = DEMO_ORDERS_DEFAULT_COUNT, seed = DEMO_ORDERS_DEFAULT_SEED): DemoOrderPlan[] {
	const r = seededRandom(seed);
	const end = dayStart(DEMO_ORDERS_WINDOW.to) + DAY - 1;
	const days: Array<readonly [string, number]> = [];
	for (let ms = dayStart(DEMO_ORDERS_WINDOW.from); ms <= end; ms += DAY) {
		const day = isoDay(ms);
		days.push([day, dayWeight(day)]);
	}
	// Shopping hours in India, busiest in the evening.
	const hours = [
		[10, 3],
		[11, 3],
		[12, 4],
		[13, 4],
		[14, 5],
		[15, 4],
		[16, 4],
		[17, 4],
		[18, 5],
		[19, 6],
		[20, 9],
		[21, 10],
		[22, 8],
		[23, 4],
	] as const;
	const moments = Array.from({ length: count }, () => {
		const day = weighted(days, r());
		const hour = weighted(hours, r());
		return dayStart(day) + hour * HOUR + Math.floor(r() * 60) * 60 * 1000;
	}).sort((a, b) => a - b);

	// Where each order ends up: the newest are open, then shipped; of the rest a few are cancelled or returned.
	const outcomes: DemoOutcome[] = moments.map(() => 'delivered');
	const open = Math.round(count * 0.08);
	const shipped = Math.round(count * 0.1);
	for (let i = 0; i < count; i += 1) {
		const fromNewest = count - 1 - i;
		if (fromNewest < open) outcomes[i] = 'open';
		else if (fromNewest < open + shipped) outcomes[i] = 'shipped';
	}
	const older = outcomes.flatMap((outcome, i) => (outcome === 'delivered' ? [i] : []));
	const cancelled = Math.round(count * 0.07);
	const returned = Math.round(count * 0.05);
	const shuffled = older
		.map((i) => [i, r()] as const)
		.sort((a, b) => a[1] - b[1])
		.map(([i]) => i);
	for (const i of shuffled.slice(0, cancelled)) outcomes[i] = 'cancelled';
	for (const i of shuffled.slice(cancelled, cancelled + returned)) outcomes[i] = 'returned';

	return moments.map((at, i) => {
		const abroad = r() < 0.15;
		const country = abroad
			? weighted(
					ABROAD_COUNTRIES.map((item) => [item, item.weight] as const),
					r(),
				)
			: null;
		let place: DemoPlace;
		if (country) {
			const [city, state, subdivisionCode, postalCode, street] = pick(country.places, r());
			place = { city, state, subdivisionCode, postalCode, street };
		} else place = indiaPlace(r);
		const business = !abroad && r() < 0.05 ? Math.floor(r() * 3) : null;
		const payment: DemoPayment = abroad
			? 'paypal'
			: business !== null
				? 'onAccount'
				: weighted(
						[
							['upi', 50],
							['card', 30],
							['bankTransfer', 20],
						] as const,
						r(),
					);
		const lineCount = r() < 0.2 ? 2 : 1;
		const lines = Array.from({ length: lineCount }, () => ({ pick: r(), quantity: r() < 0.1 ? 2 : 1 }));
		const outcome = outcomes[i] as DemoOutcome;
		return {
			n: i + 1,
			market: abroad ? 'abroad' : 'india',
			countryCode: country?.countryCode ?? 'IN',
			currency: country?.currency ?? 'INR',
			place,
			house: 1 + Math.floor(r() * 180),
			indianInvoice: abroad ? indiaPlace(r) : null,
			invoiceAtCheckout: abroad && r() < 1 / 3,
			buyer: r(),
			business,
			lines,
			payment,
			outcome,
			steps: stepsFor(at, abroad, payment, outcome, end, r),
		};
	});
}

/** Every step of one order, from its moment, each kept inside the window. */
function stepsFor(
	at: number,
	abroad: boolean,
	payment: DemoPayment,
	outcome: DemoOutcome,
	end: number,
	r: () => number,
): DemoOrderPlan['steps'] {
	const steps: DemoOrderPlan['steps'] = [];
	let t = at;
	const add = (step: DemoStep, after: number) => {
		t = Math.min(t + after, end);
		steps.push({ step, at: new Date(t).toISOString() });
	};
	add('create', 0);
	if (payment === 'paypal') {
		add('requestPayment', 5 * 60 * 1000);
		if (outcome === 'cancelled' || (outcome === 'open' && r() < 0.5)) {
			if (outcome === 'cancelled') add('cancel', DAY * (2 + r() * 3));
			return steps;
		}
		add('checkPayment', HOUR * (0.5 + r() * 6));
	}
	if (outcome === 'cancelled') {
		add('cancel', HOUR * (2 + r() * 40));
		return steps;
	}
	add('process', HOUR * (2 + r() * 18));
	if (outcome === 'open') return steps;
	add('pack', HOUR * (6 + r() * 18));
	add('ship', HOUR * (4 + r() * 20));
	if (outcome === 'shipped') return steps;
	add('deliver', DAY * (abroad ? 5 + r() * 5 : 2 + r() * 3));
	if (outcome === 'returned') {
		add('returnAsked', DAY * (2 + r() * 4));
		add('returnReceived', DAY * (2 + r() * 2));
		add('returnRefunded', HOUR * (4 + r() * 20));
	}
	if (payment === 'onAccount') add('settleOnAccount', DAY * (15 + r() * 25));
	return steps;
}

/** How many of each, for the run's closing line and the docs. */
export function tally<K extends string>(values: readonly K[]): Record<K, number> {
	const counts = {} as Record<K, number>;
	for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
	return counts;
}
