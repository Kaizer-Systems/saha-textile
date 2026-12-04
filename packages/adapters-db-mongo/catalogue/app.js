/*
 * NEXT-GEN-UI · Schema Observatory page
 * What: the catalogue page: the cluster map (C2), then the chosen collection with its fields and the collections they
 * point at (C3), its indexes in words (C4), the routes and jobs that use it (C5), a few documents from the API
 * sandbox's demo data (C6) and an example document; above them, what changed since the last release (C7), and under
 * the search, filters that light the new or changed collections on the map.
 * Why: a reader starts from where a collection sits and follows its links, instead of scrolling a list of names.
 * How: catalogue.json is generated at build time; nothing here reads a database (the sample documents were exported
 * from the sandbox's demo data when the catalogue was built). `#orders` in the address opens a collection, so a link
 * to one can be shared.
 * Tuning knobs: USED_BY_SHOWN (routes, and changes, before "Show all"), star sizes in mountCatalogue.
 */
import {
	bestMatch,
	changeRows,
	changesLead,
	changesNote,
	changesSummary,
	collectionsWith,
	countsText,
	goneText,
	layoutMap,
	NARROW_COLUMNS,
	matches,
	newCollectionText,
	pathParts,
	relatedCollections,
	sampleLabel,
	samplesNote,
	typeWords,
	usedByRows,
} from './catalogue-view.js';

const SVG = 'http://www.w3.org/2000/svg';
export const USED_BY_SHOWN = 12;
/** Below this width (in CSS pixels) the map uses two columns. */
export const NARROW_MAP = 560;
/** The colour each kind of change borrows from Used by's methods: added as POST, removed as DELETE, changed as PATCH. */
const CHANGE_COLOURS = { NEW: 'post', ADDED: 'post', REMOVED: 'delete', CHANGED: 'patch' };

function element(doc, tag, className, text) {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (typeof text === 'string') node.textContent = text;
	return node;
}

function svgElement(doc, tag, attributes) {
	const node = doc.createElementNS(SVG, tag);
	for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
	return node;
}

/** Starts the page: loads catalogue.json, draws the map and opens the collection named in the address. */
export function startCatalogue(doc, fetchCatalogue, location) {
	const detail = doc.querySelector('#model-detail');
	return fetchCatalogue('./catalogue.json')
		.then((response) => {
			if (!response.ok) throw new Error(`Catalogue request failed with ${response.status}`);
			return response.json();
		})
		.then((payload) => mountCatalogue(doc, payload, location))
		.catch((error) => {
			detail.replaceChildren(
				element(doc, 'p', 'empty-state', `The generated catalogue could not be loaded: ${error.message}`),
			);
		});
}

/** Draws the page for a loaded catalogue; returns `open`, which shows one collection. */
export function mountCatalogue(doc, payload, location) {
	const mapHost = doc.querySelector('#catalogue-map');
	const detail = doc.querySelector('#model-detail');
	const counts = doc.querySelector('#catalogue-counts');
	const search = doc.querySelector('#catalogue-search');
	const byCollection = new Map(payload.models.map((model) => [model.collection, model]));
	const clusterLabels = new Map(payload.clusters.map((cluster) => [cluster.id, cluster.label]));
	const narrow = mapHost.clientWidth > 0 && mapHost.clientWidth < NARROW_MAP;
	const layout = layoutMap(payload.clusters, payload.models, narrow ? NARROW_COLUMNS : undefined);
	const svg = svgElement(doc, 'svg', {
		viewBox: `0 0 ${layout.width} ${layout.height}`,
		role: 'group',
		'aria-label': 'Collections grouped in clusters',
	});
	const lines = svgElement(doc, 'g', { class: 'map-links' });
	svg.append(lines);
	for (const cluster of layout.clusters) {
		const group = svgElement(doc, 'g', { class: 'map-cluster' });
		group.append(
			svgElement(doc, 'circle', {
				cx: cluster.x,
				cy: cluster.y,
				r: cluster.r,
				fill: cluster.colour,
				'fill-opacity': 0.06,
				stroke: cluster.colour,
				'stroke-opacity': 0.28,
			}),
		);
		cluster.lines.forEach((line, index) => {
			const label = svgElement(doc, 'text', {
				x: cluster.x,
				y: cluster.y - cluster.r - 8 - (cluster.lines.length - 1 - index) * 13,
				'text-anchor': 'middle',
				class: 'map-cluster-label',
			});
			label.textContent = line;
			group.append(label);
		});
		svg.append(group);
	}
	const stars = new Map();
	for (const [collection, place] of layout.stars) {
		const model = byCollection.get(collection);
		const star = svgElement(doc, 'circle', {
			cx: place.x,
			cy: place.y,
			r: 4.5,
			fill: place.colour,
			class: 'map-star',
			tabindex: 0,
			role: 'button',
			'aria-label': collection,
			'data-collection': collection,
		});
		const title = svgElement(doc, 'title', {});
		title.textContent = `${collection} · ${model.fields.length} fields · ${model.indexes.length} indexes`;
		star.append(title);
		star.addEventListener('click', () => open(collection, true));
		star.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				open(collection, true);
			}
		});
		svg.append(star);
		stars.set(collection, { star, place });
	}
	mapHost.replaceChildren(svg);

	let query = '';
	let current;
	/** C7: the collections a pressed filter under the search keeps lit, if one is pressed. */
	let chosen;
	const visible = () =>
		payload.models.filter(
			(model) =>
				matches(model, clusterLabels.get(model.cluster), query) && (!chosen || chosen.has(model.collection)),
		);

	function filter() {
		const shown = new Set(visible().map((model) => model.collection));
		for (const [collection, { star }] of stars)
			star.setAttribute('fill-opacity', shown.has(collection) ? '1' : '0.15');
		counts.textContent = countsText(payload, query || chosen ? shown.size : undefined);
	}

	/** C7: under the search, what the changes are counted from, and filters for the new and the changed collections. */
	function renderChangeFilters() {
		const row = element(doc, 'div', 'chip-row catalogue-changes');
		const filters = [
			['New collections', collectionsWith(payload.models, 'new')],
			['Changed', collectionsWith(payload.models, 'changed')],
		].map(([label, set]) => {
			const button = element(doc, 'button', 'collection-chip', `${label} · ${set.size}`);
			button.type = 'button';
			button.setAttribute('aria-pressed', 'false');
			return { button, set };
		});
		for (const { button, set } of filters) {
			button.addEventListener('click', () => {
				chosen = chosen === set ? undefined : set;
				for (const other of filters) other.button.setAttribute('aria-pressed', String(chosen === other.set));
				filter();
			});
		}
		row.append(
			element(doc, 'span', 'catalogue-counts', changesLead(payload.changes.since)),
			...filters.map(({ button }) => button),
			element(doc, 'span', 'catalogue-counts', goneText(payload.changes.gone)),
		);
		search.closest('.observatory-controls').append(row);
	}

	function drawLinks(model) {
		lines.replaceChildren();
		const here = stars.get(model.collection);
		for (const [collection, { star }] of stars) {
			star.setAttribute('r', collection === model.collection ? '7' : '4.5');
			star.classList.toggle('is-selected', collection === model.collection);
		}
		for (const collection of relatedCollections(model)) {
			const there = stars.get(collection);
			if (!there) continue;
			lines.append(
				svgElement(doc, 'line', {
					x1: here.place.x,
					y1: here.place.y,
					x2: there.place.x,
					y2: there.place.y,
					stroke: there.place.colour,
					'stroke-opacity': 0.6,
					'stroke-width': 1.2,
					'stroke-dasharray': '3 3',
				}),
			);
		}
	}

	function chip(collection, text) {
		const button = element(doc, 'button', 'collection-chip', text);
		button.type = 'button';
		button.addEventListener('click', () => open(collection, true));
		return button;
	}

	function changeRow(row) {
		const item = element(doc, 'div', 'used-row');
		// The name and its words share one line box, so a long line wraps between words, never inside a field name.
		const text = element(doc, 'span');
		text.append(
			element(doc, 'span', 'used-path', row.path),
			' \u2002',
			element(doc, 'span', 'used-job', row.words),
		);
		item.append(element(doc, 'span', `used-method used-method--${CHANGE_COLOURS[row.kind]}`, row.kind), text);
		return item;
	}

	function panel(title) {
		const section = element(doc, 'section', 'catalogue-panel');
		section.append(element(doc, 'h2', '', title));
		detail.append(section);
		return section;
	}

	function renderFields(model) {
		const section = panel('Fields');
		const wrap = element(doc, 'div', 'table-wrap');
		const table = element(doc, 'table');
		const head = element(doc, 'thead');
		const headRow = element(doc, 'tr');
		for (const label of ['Field', 'Type', 'Points at']) headRow.append(element(doc, 'th', '', label));
		head.append(headRow);
		const body = element(doc, 'tbody');
		for (const field of model.fields) {
			const row = element(doc, 'tr');
			if (field.temporaryShape) row.dataset.temporary = 'true';
			const target = element(doc, 'td', 'field-target');
			if (field.pointsAt) for (const to of field.pointsAt) target.append(chip(to, `${to} →`));
			else if (field.pointsAtNote) target.append(element(doc, 'span', 'panel-note', field.pointsAtNote));
			// The name in its word pieces: on a narrow screen it wraps between them (styles.css), never mid-word.
			const name = element(doc, 'td', 'field-path');
			for (const part of pathParts(field.path)) name.append(element(doc, 'span', 'field-part', part));
			row.append(name, element(doc, 'td', 'field-policy', typeWords(field)), target);
			body.append(row);
		}
		table.append(head, body);
		wrap.append(table);
		section.append(wrap);
	}

	function renderIndexes(model) {
		const section = panel('Indexes');
		if (model.indexes.length === 0) {
			section.append(element(doc, 'p', 'empty-state', 'No indexes besides the document id.'));
			return;
		}
		const grid = element(doc, 'div', 'index-grid');
		for (const index of model.indexes) {
			const card = element(doc, 'article', 'index-card');
			card.title = index.declared;
			card.append(element(doc, 'span', 'index-kind', index.kind), element(doc, 'span', 'index-text', index.text));
			grid.append(card);
		}
		section.append(grid);
	}

	function renderPointedAt(model) {
		if (model.pointedAtBy.length === 0) return;
		const section = panel('Pointed at by');
		const chips = element(doc, 'div', 'chip-row');
		for (const collection of model.pointedAtBy) chips.append(chip(collection, collection));
		section.append(chips);
	}

	function usedRow(row) {
		const item = element(doc, 'div', 'used-row');
		item.append(element(doc, 'span', `used-method used-method--${row.method.toLowerCase()}`, row.method));
		if (row.kind === 'job') {
			item.append(element(doc, 'span', 'used-job', `${row.name}, ${row.schedule}`));
			return item;
		}
		const path = element(doc, row.href ? 'a' : 'span', 'used-path', row.path);
		if (row.href) path.href = row.href;
		path.title = row.summary ?? row.operationId ?? 'Not in the API reference';
		item.append(path);
		return item;
	}

	function renderUsedBy(model) {
		const section = panel('Used by');
		const { routes, jobs } = usedByRows(payload, model);
		if (routes.length + jobs.length === 0) {
			section.append(element(doc, 'p', 'empty-state', 'No API route or job reaches this collection.'));
			return;
		}
		const list = element(doc, 'div', 'used-list');
		for (const row of routes.slice(0, USED_BY_SHOWN)) list.append(usedRow(row));
		section.append(list);
		if (routes.length > USED_BY_SHOWN) {
			const more = element(doc, 'button', 'collection-chip', `Show all ${routes.length} routes`);
			more.type = 'button';
			more.addEventListener('click', () => {
				for (const row of routes.slice(USED_BY_SHOWN)) list.append(usedRow(row));
				more.remove();
			});
			section.append(more);
		}
		if (jobs.length > 0) {
			const jobList = element(doc, 'div', 'used-list');
			for (const row of jobs) jobList.append(usedRow(row));
			section.append(jobList);
		}
	}

	/** C7: right under the heading, what changed in this collection since the last release. */
	function renderChanges(model) {
		if (!payload.changes) return;
		const section = panel('Changes since the last release');
		section.append(element(doc, 'p', 'panel-note', changesNote(payload.changes.since)));
		if (model.changes.status === 'new') {
			const list = element(doc, 'div', 'used-list changes-line');
			const item = element(doc, 'div', 'used-row');
			item.append(
				element(doc, 'span', `used-method used-method--${CHANGE_COLOURS.NEW}`, 'NEW'),
				element(doc, 'span', 'used-job', newCollectionText(model)),
			);
			list.append(item);
			section.append(list);
			return;
		}
		if (model.changes.status === 'same') {
			section.append(
				element(
					doc,
					'p',
					'empty-state changes-line',
					'No field has been added, removed or changed since then.',
				),
			);
			return;
		}
		const rows = changeRows(model);
		const list = element(doc, 'div', 'used-list');
		for (const row of rows.slice(0, USED_BY_SHOWN)) list.append(changeRow(row));
		section.append(element(doc, 'p', 'catalogue-counts changes-summary', changesSummary(model.changes)), list);
		if (rows.length > USED_BY_SHOWN) {
			const more = element(doc, 'button', 'collection-chip', `Show all ${rows.length} changes`);
			more.type = 'button';
			more.addEventListener('click', () => {
				for (const row of rows.slice(USED_BY_SHOWN)) list.append(changeRow(row));
				more.remove();
			});
			section.append(more);
		}
	}

	/** C6: a few documents from the sandbox's demo data, one shown at a time, chosen by its button. */
	function renderSamples(model) {
		if (!payload.samples) return;
		const section = panel('Sample documents');
		const documents = model.samples ?? [];
		if (documents.length === 0) {
			section.append(element(doc, 'p', 'empty-state', "The sandbox's demo data has none of these yet."));
			return;
		}
		section.append(
			element(doc, 'p', 'panel-note', samplesNote(payload.samples, model.collection, documents.length)),
		);
		const choices = element(doc, 'div', 'chip-row sample-choices');
		const shown = element(doc, 'pre', 'sample-document');
		const show = (chosen) => {
			shown.textContent = JSON.stringify(documents[chosen], null, 2);
			[...choices.children].forEach((button, index) =>
				button.setAttribute('aria-pressed', String(index === chosen)),
			);
		};
		documents.forEach((sample, index) => {
			const button = element(doc, 'button', 'collection-chip', sampleLabel(sample, index));
			button.type = 'button';
			button.addEventListener('click', () => show(index));
			choices.append(button);
		});
		section.append(choices, shown);
		show(0);
	}

	function open(collection, fromReader) {
		const model = byCollection.get(collection) ?? byCollection.get('orders') ?? payload.models[0];
		detail.replaceChildren();
		const header = element(doc, 'header', 'model-heading');
		const identity = element(doc, 'div');
		identity.append(
			element(doc, 'p', 'eyebrow', clusterLabels.get(model.cluster)),
			element(doc, 'h2', '', model.collection),
			element(doc, 'p', '', model.purpose),
		);
		header.append(identity, element(doc, 'code', 'source-path', model.source));
		detail.append(header);
		const loose = model.fields.filter((field) => field.temporaryShape).map((field) => field.path);
		if (loose.length > 0) {
			const warning = element(doc, 'section', 'limitation-panel');
			warning.append(
				element(doc, 'strong', '', 'Fields without a fixed shape'),
				element(doc, 'span', '', loose.join(', ')),
			);
			detail.append(warning);
		}
		renderChanges(model);
		renderFields(model);
		renderIndexes(model);
		renderPointedAt(model);
		renderUsedBy(model);
		renderSamples(model);
		const example = panel('Example document');
		example.append(
			element(
				doc,
				'p',
				'panel-note',
				'Made from the field list alone. Fields that are not returned unless asked for are left out; no stored data is used.',
			),
			element(doc, 'pre', '', JSON.stringify(model.example, null, 2)),
		);
		drawLinks(model);
		current = model.collection;
		if (fromReader) {
			location.hash = model.collection;
			if (typeof detail.scrollIntoView === 'function') detail.scrollIntoView({ block: 'nearest' });
		}
		return current;
	}

	search.addEventListener('input', (event) => {
		query = event.currentTarget.value.trim().toLocaleLowerCase('en');
		filter();
	});
	search.addEventListener('keydown', (event) => {
		const best = query ? bestMatch(payload.models, clusterLabels, query) : undefined;
		if (event.key === 'Enter' && best) {
			event.preventDefault();
			open(best.collection, true);
		}
	});
	doc.defaultView.addEventListener('hashchange', () => {
		const wanted = decodeURIComponent(location.hash.slice(1));
		if (wanted !== current) open(wanted, false);
	});
	if (payload.changes) renderChangeFilters();
	filter();
	open(decodeURIComponent(location.hash.slice(1)), false);
	return { open };
}

startCatalogue(document, (url) => fetch(url), window.location);
