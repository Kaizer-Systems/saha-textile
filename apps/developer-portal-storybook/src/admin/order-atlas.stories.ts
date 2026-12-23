import type { Meta, StoryObj } from '@storybook/angular';

import type { Words } from '../../../admin/src/app/features/insights/charts/base';
import { globeFormat, globeLabels } from '../../../admin/src/app/features/insights/globe/globe-words';
import {
	ATLAS_LEVELS,
	type AtlasPlace,
	type AtlasPlaceInput,
	type AtlasRange,
	type AtlasSource,
	type MapFileLoader,
	mapFiles,
} from '../../../admin/src/app/shared/ui/order-atlas/order-atlas';
import { OrderAtlasComponent } from '../../../admin/src/app/shared/ui/order-atlas/order-atlas.component';
import type { AtlasOrderRow } from '../../../admin/src/app/shared/ui/order-atlas/order-list-panel';
import englishWords from '../../../admin/public/assets/i18n/en.json';
import bengaliWords from '../../../admin/public/assets/i18n/bn.json';

/**
 * The order globe (`app-order-atlas`) on the Insights dashboard's "Where orders come from" card. It opens
 * on the continents, one number each; a click on a number or a shape turns and zooms the same globe to the
 * next level: country, State, city, postal code, and last the orders themselves as dots with a table.
 * Drag turns the globe, Ctrl or ⌘ with the mouse wheel zooms, and Back or the breadcrumb steps out.
 *
 * The stories read sample map files that Storybook serves from `static/order-atlas-maps` (the continents,
 * the countries and India's States, copied unchanged from the order globe's map build, India to its
 * official outline) and a dozen made-up orders: Kolkata, Durgapur, Mumbai, New Delhi and Bengaluru in
 * India, then the United Arab Emirates, the United Kingdom and the United States, which open straight onto
 * their orders.
 */
const asWords =
	(table: Record<string, string>): Words =>
	(key, params) =>
		(table[key] ?? key).replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(params?.[name] ?? ''));
const english = asWords(englishWords as Record<string, string>);
const bengali = asWords(bengaliWords as Record<string, string>);

/** A place on an order's way down: its key at that level, and a position where the map has none. */
interface Spot {
	key: string;
	lon?: number;
	lat?: number;
	/** A postal code's area. */
	sub?: string;
}

interface SampleOrder {
	row: AtlasOrderRow;
	/** Continent, country, State, city and postal code, as far as the sample knows them. */
	path: readonly Spot[];
}

const spot = (key: string, lon?: number, lat?: number, sub?: string): Spot => ({ key, lon, lat, sub });

const asia = spot('Asia');
const europe = spot('Europe');
const northAmerica = spot('North America');
const india = spot('IN');
const westBengal = spot('IN-WB');
const maharashtra = spot('IN-MH');
const delhi = spot('IN-DL');
const karnataka = spot('IN-KA');
const kolkata = spot('Kolkata', 88.363, 22.5626);
const durgapur = spot('Durgapur', 87.308, 23.5158);
const mumbai = spot('Mumbai', 72.8826, 19.0728);
const newDelhi = spot('New Delhi', 77.2148, 28.6214);
const bengaluru = spot('Bengaluru', 77.5937, 12.9719);
const inKolkata = [asia, india, westBengal, kolkata];

function sampleOrders(w: Words): SampleOrder[] {
	const status = (name: string) => w(`ord_status_${name}`);
	const order = (
		no: number,
		when: string,
		who: string,
		amount: number,
		state: string,
		path: readonly Spot[],
	): SampleOrder => ({
		row: { id: `sample-${no}`, no: `ST-${no}`, when, who, amount, status: status(state) },
		path,
	});
	return [
		order(1042, '2026-12-01T11:20:00Z', 'Mou Ghosh', 12_400, 'placed', [
			...inKolkata,
			spot('700019', 88.365, 22.5276, 'Ballygunge'),
		]),
		order(1039, '2026-11-29T06:45:00Z', 'Sudeshna Das', 8_650, 'packed', [
			...inKolkata,
			spot('700019', 88.365, 22.5276, 'Ballygunge'),
		]),
		order(1031, '2026-11-24T09:10:00Z', 'Debjani Mitra', 21_900, 'shipped', [
			...inKolkata,
			spot('700032', 88.3714, 22.499, 'Jadavpur'),
		]),
		order(1027, '2026-11-20T13:30:00Z', 'Sohini Basu', 6_300, 'delivered', [
			...inKolkata,
			spot('700091', 88.4172, 22.5867, 'Salt Lake'),
		]),
		order(1018, '2026-11-12T08:05:00Z', 'Anita Roy', 4_850, 'delivered', [
			asia,
			india,
			westBengal,
			durgapur,
			spot('713216', 87.2934, 23.5481, 'Durgapur City Centre'),
		]),
		order(1040, '2026-11-30T15:40:00Z', 'Priya Iyer', 18_200, 'processing', [
			asia,
			india,
			maharashtra,
			mumbai,
			spot('400050', 72.8295, 19.0596, 'Bandra West'),
		]),
		order(1022, '2026-11-16T05:25:00Z', 'Kavita Rao', 9_750, 'delivered', [
			asia,
			india,
			maharashtra,
			mumbai,
			spot('400050', 72.8295, 19.0596, 'Bandra West'),
		]),
		order(1035, '2026-11-27T10:15:00Z', 'Ritu Sharma', 14_600, 'out_for_delivery', [
			asia,
			india,
			delhi,
			newDelhi,
			spot('110001', 77.2167, 28.6315, 'Connaught Place'),
		]),
		order(1025, '2026-11-18T07:50:00Z', 'Meera Nair', 7_300, 'shipped', [
			asia,
			india,
			karnataka,
			bengaluru,
			spot('560034', 77.6245, 12.9352, 'Koramangala'),
		]),
		order(1037, '2026-11-28T17:05:00Z', 'Farhana Akhter', 26_500, 'shipped', [asia, spot('AE')]),
		order(1033, '2026-11-25T12:00:00Z', 'Nandini Chatterjee', 31_800, 'delivered', [europe, spot('GB')]),
		order(1029, '2026-11-22T19:35:00Z', 'Ishita Bose', 28_400, 'packed', [northAmerica, spot('US')]),
	];
}

/**
 * The globe's data source over the sample orders, as the API answers it: each level's places inside the
 * place above, most orders first, and a place's newest orders. A place with nothing smaller below it opens
 * straight onto its orders.
 */
function sampleSource(orders: readonly SampleOrder[]): AtlasSource {
	const inside = (path: readonly AtlasPlace[]) =>
		orders.filter((order) => path.every((place, depth) => order.path[depth]?.key === place.key));
	return {
		counts: async (level, parents) => {
			const depth = ATLAS_LEVELS.indexOf(level);
			const places = new Map<string, AtlasPlaceInput>();
			for (const order of inside(parents)) {
				const here = order.path[depth];
				if (!here) continue;
				const place = places.get(here.key) ?? {
					key: here.key,
					count: 0,
					lat: here.lat ?? null,
					lon: here.lon ?? null,
					sub: here.sub ?? null,
					leaf: order.path.length === depth + 1,
				};
				place.count += 1;
				places.set(here.key, place);
			}
			return [...places.values()].sort((a, b) => b.count - a.count);
		},
		orders: async (path, _range, limit) => {
			const rows = inside(path)
				.map((order) => order.row)
				.sort((a, b) => b.when.localeCompare(a.when));
			return { total: rows.length, rows: rows.slice(0, limit) };
		},
	};
}

/** The sample holds India's States only; any other country's States file is missing, as on a real map gap. */
const SAMPLE_MAPS = new Set(['continents', 'countries', 'admin1/IND']);
const sampleFiles = mapFiles(new URL('order-atlas-maps', document.baseURI).href);
const sampleMaps: MapFileLoader = (name) =>
	SAMPLE_MAPS.has(name) ? sampleFiles(name) : Promise.reject(new Error(`No sample map file ${name}`));

const range = (w: Words): AtlasRange => ({
	key: 'last_30_days',
	from: '2026-11-02',
	to: '2026-12-01',
	label: w('ins_preset_last_30_days'),
});

/** Everything the globe reads, in one language. */
const globe = (w: Words, source: AtlasSource = sampleSource(sampleOrders(w)), maps: MapFileLoader = sampleMaps) => ({
	source,
	maps,
	labels: globeLabels(w),
	format: globeFormat(w),
	range: range(w),
});

const meta = {
	title: 'Admin/Insights/Order Globe',
	component: OrderAtlasComponent,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
	argTypes: {
		openOrder: { action: 'openOrder' },
		openAll: { action: 'openAll' },
	},
	render: (args) => ({
		props: { ...args, ...globe(english) },
	}),
} satisfies Meta<OrderAtlasComponent>;

export default meta;
type Story = StoryObj<OrderAtlasComponent>;

/** The continents first. Asia opens onto India's States, then Kolkata, its postal codes and their orders. */
export const World: Story = {};

/** The same globe in বাংলা: every word comes from the admin's Bengali words, the numbers in English digits. */
export const InBengali: Story = {
	render: (args) => ({
		props: { ...args, ...globe(bengali) },
	}),
};

/** Dates with no orders: the globe still turns, and says so instead of showing numbers. */
export const NoOrders: Story = {
	render: (args) => ({
		props: { ...args, ...globe(english, sampleSource([])) },
	}),
};

/** The map files cannot be read (no connection, or the CDN is down): the globe says so and draws nothing. */
export const MapFilesUnavailable: Story = {
	render: (args) => ({
		props: {
			...args,
			...globe(english, sampleSource(sampleOrders(english)), () =>
				Promise.reject(new Error('The map files are unavailable in this story')),
			),
		},
	}),
};
