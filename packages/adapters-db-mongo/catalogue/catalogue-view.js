/*
 * NEXT-GEN-UI · Schema Observatory view logic
 * What: the catalogue page's arithmetic and wording, kept free of the page so it can be tested on its own: where each
 * cluster and star sits on the map (C2), the words for a field's type, search matching, the counts line, the
 * "Used by" rows (C5), and the sample documents' buttons and note (C6).
 * Why: the map places 180-odd collections the same way on every load, and the words stay the same wherever they show.
 * How: clusters sit on a grid in the Schema Nebula's order; each cluster's stars spiral out from its centre (Vogel's
 * sunflower spiral), so a cluster of 27 stays as even as a cluster of 2.
 * Tuning knobs: COLUMNS (NARROW_COLUMNS on a phone), CELL_WIDTH, CELL_HEIGHT, star spacing in clusterRadius,
 * CLUSTER_COLOURS.
 */

export const COLUMNS = 4;
/** On a phone the map uses two columns, so its stars stay big enough to tap. */
export const NARROW_COLUMNS = 2;
export const CELL_WIDTH = 200;
export const CELL_HEIGHT = 176;
const TOP = 30;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** One colour per cluster, readable on the portal's dark canvas; they repeat after sixteen. */
export const CLUSTER_COLOURS = [
	'#4fa3ff',
	'#4fd18b',
	'#f5b74f',
	'#e87ba4',
	'#9085e9',
	'#4fd1c5',
	'#ff8a65',
	'#a3d977',
	'#64b5f6',
	'#ffd54f',
	'#ba68c8',
	'#4dd0e1',
	'#f06292',
	'#81c784',
	'#c5a880',
	'#ff7a7a',
];

/** A cluster label in one line, or two when it is long ("Payments, FX & shipping" / "configuration"). */
export function splitLabel(label) {
	if (label.length <= 22) return [label];
	const words = label.split(/\s+/);
	let first = '';
	let second = '';
	for (const word of words) {
		if (!second && `${first} ${word}`.trim().length <= Math.ceil(label.length / 2) + 2)
			first = `${first} ${word}`.trim();
		else second = `${second} ${word}`.trim();
	}
	return [first, second].filter(Boolean);
}

/** Big enough for its stars at an even spacing. */
export function clusterRadius(count) {
	return Math.round(16 + 9 * Math.sqrt(count));
}

/** Where every cluster and star sits; the same input always gives the same map. */
export function layoutMap(clusters, models, columns = COLUMNS) {
	const placedClusters = [];
	const stars = new Map();
	clusters.forEach((cluster, index) => {
		const members = models.filter((model) => model.cluster === cluster.id);
		const column = index % columns;
		const row = Math.floor(index / columns);
		const x = column * CELL_WIDTH + CELL_WIDTH / 2;
		const lines = splitLabel(cluster.label);
		const y = TOP + row * CELL_HEIGHT + CELL_HEIGHT / 2 + (lines.length - 1) * 6;
		const r = clusterRadius(members.length);
		const colour = CLUSTER_COLOURS[index % CLUSTER_COLOURS.length];
		placedClusters.push({ ...cluster, x, y, r, colour, lines, count: members.length });
		members.forEach((model, at) => {
			const distance = members.length === 1 ? 0 : (r - 9) * Math.sqrt((at + 0.5) / members.length);
			const angle = at * GOLDEN_ANGLE;
			stars.set(model.collection, {
				x: Math.round((x + distance * Math.cos(angle)) * 10) / 10,
				y: Math.round((y + distance * Math.sin(angle)) * 10) / 10,
				colour,
				cluster: cluster.id,
			});
		});
	});
	const rows = Math.max(1, Math.ceil(clusters.length / columns));
	return { width: columns * CELL_WIDTH, height: TOP + rows * CELL_HEIGHT, clusters: placedClusters, stars };
}

const TYPE_WORDS = {
	String: 'string',
	Number: 'number',
	Boolean: 'yes or no',
	Date: 'date',
	Mixed: 'any shape',
	Embedded: 'object',
	ObjectId: 'id',
	Buffer: 'binary',
	Decimal128: 'decimal',
	Map: 'map',
	UUID: 'id',
	BigInt: 'number',
	Double: 'number',
	Int32: 'number',
};

function typeWord(type) {
	return TYPE_WORDS[type] ?? type.toLowerCase();
}

const SHOWN_VALUES = 6;

/** "string · required", "pending | paid | refunded", "list of ids", "number · default 0". */
export function typeWords(field) {
	const id = Array.isArray(field.pointsAt);
	let base;
	if (field.enum.length > 0) {
		const shown = field.enum.slice(0, SHOWN_VALUES).map(String).join(' | ');
		base = field.enum.length > SHOWN_VALUES ? `${shown} | … ${field.enum.length - SHOWN_VALUES} more` : shown;
	} else if (field.type === 'Array') {
		const element = field.elementType ? typeWord(field.elementType) : 'any shape';
		base = id ? 'list of ids' : `list of ${element === 'object' ? 'objects' : `${element}s`}`;
	} else {
		base = id ? 'id' : typeWord(field.type);
	}
	const parts = [base];
	if (field.required) parts.push('required');
	if (field.default !== undefined && field.default !== null && field.default !== '<generated>') {
		parts.push(`default ${JSON.stringify(field.default)}`);
	}
	if (field.default === '<generated>') parts.push('filled in automatically');
	if (field.sensitive) parts.push('not returned unless asked for');
	return parts.join(' · ');
}

/**
 * A field path in the pieces a narrow field table may wrap it at: where a capital follows a small letter or a digit,
 * before the last capital of a run of capitals that starts a word, and after a dot ("shipsFromLocationId" → ships,
 * From, Location, Id; "lines[].variantId" → lines[]., variant, Id). The pieces always join back to the path.
 */
export function pathParts(path) {
	return path.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=\.)(?=.)/u);
}

/** Whether a search matches a collection: its name, model, cluster, description, or any field, type or value. */
export function matches(model, clusterLabel, query) {
	if (!query) return true;
	const haystack = [
		model.collection,
		model.model,
		clusterLabel,
		model.purpose,
		...model.fields.flatMap((field) => [
			field.path,
			field.type,
			field.elementType ?? '',
			...field.enum.map(String),
		]),
	]
		.join(' ')
		.toLocaleLowerCase('en');
	return haystack.includes(query);
}

/** "188 collections · 1,358 fields · 374 indexes", or "12 of 188 collections match · …" while searching. */
export function countsText(payload, matching) {
	const number = (value) => value.toLocaleString('en-IN');
	const total = payload.counts.currentModels;
	const lead =
		matching === undefined || matching === total
			? `${number(total)} collections`
			: `${number(matching)} of ${number(total)} collections match`;
	return `${lead} · ${number(payload.counts.fields)} fields · ${number(payload.counts.indexes)} indexes`;
}

/**
 * A collection's "Used by" rows: its routes, in the order the build ranked them (routes named after the collection
 * first, then those reaching the fewest other collections), and its jobs.
 */
export function usedByRows(payload, model) {
	return {
		routes: model.usedBy.routes.map((index) => ({ kind: 'route', ...payload.routes[index] })),
		jobs: model.usedBy.jobs.map((index) => ({ kind: 'job', method: 'JOB', ...payload.jobs[index] })),
	};
}

/** The collection Enter opens while searching: one whose name matches, else the first that matches at all. */
export function bestMatch(models, clusterLabels, query) {
	const found = models.filter((model) => matches(model, clusterLabels.get(model.cluster), query));
	return found.find((model) => model.collection.toLocaleLowerCase('en').includes(query)) ?? found[0];
}

/** The collections a collection links to or is linked from, for the lines on the map. */
export function relatedCollections(model) {
	const related = new Set(model.pointedAtBy);
	for (const field of model.fields) for (const target of field.pointsAt ?? []) related.add(target);
	related.delete(model.collection);
	return related;
}

/** Fields that name a document for its button in Sample documents, in the order they are tried (C6). */
const SAMPLE_LABELS = ['orderNumber', 'number', 'sku', 'code', 'displayName', 'name', 'title', 'slug', 'key', 'email'];

/** A sample document's button: its order number, SKU, name or the like, else its id, else its place in the list. */
export function sampleLabel(sample, index) {
	for (const key of SAMPLE_LABELS) {
		const value = sample?.[key];
		const text = typeof value === 'string' ? value : typeof value?.en === 'string' ? value.en : '';
		if (text.trim()) return text.trim().slice(0, 40);
	}
	const id = sample?._id;
	if (typeof id === 'string' || typeof id === 'number') return String(id).slice(0, 40);
	if (typeof id?.$oid === 'string') return id.$oid;
	return `Document ${index + 1}`;
}

/** The line above the sample documents: how many, from where, when, and that secrets are hidden (C6). */
export function samplesNote(samples, collection, count) {
	const day = new Date(samples.takenAt).toLocaleDateString('en-IN', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'Asia/Kolkata',
	});
	return `${count} ${collection} from the sandbox's demo data, exported on ${day}. Secret-looking fields read [hidden]. Never from the live database.`;
}
