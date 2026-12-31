/*
 * NEXT-GEN-UI · Schema Observatory view logic
 * What: the catalogue page's arithmetic and wording, kept free of the page so it can be tested on its own: where each
 * cluster and star sits on the map (C2), the words for a field's type, search matching, the counts line, the
 * "Used by" rows (C5), the sample documents' buttons and note (C6), and the words for what changed since the last
 * release (C7).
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

/** "string · required", "pending | paid | refunded", "list of ids", "number · default 0", "string · copied from …". */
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
	// Where a copied value comes from and how it follows its source (scripts/catalogue/copied-values.ts).
	parts.push(...(field.copied ?? []));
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

/** "3 Dec 2026": a day in India time. */
function indiaDay(iso) {
	return new Date(iso).toLocaleDateString('en-IN', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		timeZone: 'Asia/Kolkata',
	});
}

/** The line above the sample documents: how many, from where, when, and that secrets are hidden (C6). */
export function samplesNote(samples, collection, count) {
	return `${count} ${collection} from the sandbox's demo data, exported on ${indiaDay(samples.takenAt)}. Secret-looking fields read [hidden]. Never from the live database.`;
}

/** The start of the filter row under the search: what the changes are counted from (C7). */
export function changesLead(since) {
	return since.kind === 'release'
		? `Since the last release · ${indiaDay(since.at)}`
		: `Since ${since.ref} · ${indiaDay(since.at)} · nothing released yet`;
}

/** The note at the top of a collection's changes: what they are compared with, and how (C7). */
export function changesNote(since) {
	const point =
		since.kind === 'release'
			? `This compares with the newest production release, ${since.ref}, of ${indiaDay(since.at)} (commit ${since.commit.slice(0, 8)}).`
			: `Nothing has been released yet, so this compares with ${since.ref} as it was on ${indiaDay(since.at)} (commit ${since.commit.slice(0, 8)}, ${since.note}). After the first live release it compares with the newest production release.`;
	return `${point} Worked out from the models in the code at both points; no database is read.`;
}

/** "None gone", or the collections no model writes to any more. */
export function goneText(gone) {
	return gone.length === 0 ? 'None gone' : `Gone: ${gone.join(', ')}`;
}

/** "15 added · 0 removed · 0 changed". */
export function changesSummary(changes) {
	return `${changes.added.length} added · ${changes.removed.length} removed · ${changes.changed.length} changed`;
}

const counted = (count, one, many) => `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`;

/** The one line for a collection that did not exist at the comparison point. */
export function newCollectionText(model) {
	return `The whole collection is new since then: ${counted(model.fields.length, 'field', 'fields')}, ${counted(model.indexes.length, 'index', 'indexes')}.`;
}

function valueWords(value) {
	if (value === undefined || value === null) return 'none';
	return value === '<generated>' ? 'filled in automatically' : JSON.stringify(value);
}

/** A field's kind alone, without whether it is required, its default, whether it is hidden or what it is copied from. */
function kindWords(field) {
	return typeWords({ ...field, required: false, default: undefined, sensitive: false, copied: [] });
}

/** How one field changed, in words: "allowed values + store", "now required", "default 0 → 1", "was string, now …". */
export function changeWords(change, before, after) {
	switch (change.what) {
		case 'values': {
			const parts = [];
			if (change.added.length > 0) parts.push(`+ ${change.added.map(String).join(', ')}`);
			if (change.removed.length > 0) parts.push(`− ${change.removed.map(String).join(', ')}`);
			return `allowed values ${parts.join('; ')}`;
		}
		case 'required':
			return change.to ? 'now required' : 'no longer required';
		case 'hidden':
			return change.to ? 'now not returned unless asked for' : 'now returned';
		case 'default':
			return `default ${valueWords(change.from)} → ${valueWords(change.to)}`;
		default:
			return `was ${kindWords(before)}, now ${kindWords(after)}`;
	}
}

/** A changed collection's rows: fields removed first, then changed, then added, each with its words (C7). */
export function changeRows(model) {
	const { changes } = model;
	const now = new Map(model.fields.map((field) => [field.path, field]));
	return [
		...changes.removed.map((field) => ({ kind: 'REMOVED', path: field.path, words: `was ${typeWords(field)}` })),
		...changes.changed.map((row) => ({
			kind: 'CHANGED',
			path: row.path,
			words: row.changes.map((change) => changeWords(change, row.before, now.get(row.path))).join(' · '),
		})),
		...changes.added.map((path) => ({ kind: 'ADDED', path, words: typeWords(now.get(path)) })),
	];
}

/** The collections a filter under the search lights: new ones, or ones whose fields changed (C7). */
export function collectionsWith(models, status) {
	return new Set(models.filter((model) => model.changes.status === status).map((model) => model.collection));
}
