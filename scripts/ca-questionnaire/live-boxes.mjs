/**
 * The follow-up boxes of the live questionnaire page (developer, 26 Dec 2026): a red box holds questions whose answers
 * don't agree, a yellow one a question whose answer needs more details. A box is a question of its own, above the ones
 * inside it, with its own options and text box.
 *
 * What a box says describes the owner's answers, and this repository is public, so no box is ever written here: the
 * boxes come from a file kept outside it (`pnpm portal:answers boxes <boxes.json>`) and live in the answers file. That
 * file is a list of
 *
 *   { "of": ["r2:A1.1"], "tone": "more", "text": "…", "why": "…", "need": "…",
 *     "table": { "head": ["Detail", "Value"], "rows": [["Name", ""]] }, "options": [["Its name.", "What it means."]] }
 *
 * `boxQuestions` makes each a question like any other (key, options, cells, words' hash, and blocks for the Word form),
 * with what the page needs to draw it around its own questions.
 */
import { fillCells, optionKeys, questionHash } from './live-questions.mjs';

export const TONES = ['conflict', 'more'];

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isRow = (row, width) =>
	Array.isArray(row) && row.length === width && row.every((cell) => typeof cell === 'string');

/** Why `raw` is not a box, or null. */
function problemOf(raw, live, taken) {
	if (!Array.isArray(raw?.of) || raw.of.length === 0) return 'names no question';
	const missing = raw.of.filter((key) => !live.questions[key]);
	if (missing.length) return `names questions that are not on the page (${missing.join(', ')})`;
	if (new Set(raw.of.map((key) => live.questions[key].round)).size > 1) return 'holds questions of two rounds';
	const moved = raw.of.filter((key) => key in live.links.moved);
	if (moved.length) return `holds a question round 4 moved (${moved.join(', ')})`;
	const twice = raw.of.filter((key, i) => taken.has(key) || raw.of.indexOf(key) !== i);
	if (twice.length) return `holds a question that is in a box already (${twice.join(', ')})`;
	if (!TONES.includes(raw.tone)) return `needs a tone: ${TONES.join(' or ')}`;
	if (raw.tone === 'conflict' && raw.of.length < 2) return 'needs two questions to disagree';
	if (!isText(raw.text) || !isText(raw.why)) return 'needs its question (text) and why it is there (why)';
	if (raw.need !== undefined && !isText(raw.need)) return 'has an empty need';
	if (raw.table !== undefined) {
		const { head, rows } = raw.table ?? {};
		if (!Array.isArray(head) || !isRow(head, head.length) || !Array.isArray(rows) || !rows.length)
			return 'has a table without a head or rows';
		if (!rows.every((row) => isRow(row, head.length) && isText(row[0])))
			return 'has a table row that does not fit its head';
	}
	if (
		!Array.isArray(raw.options) ||
		!raw.options.length ||
		!raw.options.every((option) => isRow(option, 2) && isText(option[0]))
	)
		return 'needs options, each a name and what it means';
	return null;
}

/** "A1.1", "A1.1 and A1.2", "A1.1, A1.2 and A1.3". */
function listed(ids) {
	const last = ids.at(-1);
	return ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${last}` : last;
}

/** The boxes in `list` as questions, in page order; throws, naming the box, when one cannot be drawn. */
export function boxQuestions(list, live) {
	if (!Array.isArray(list)) throw new Error('The boxes file is not a list of boxes.');
	const order = live.rounds.flatMap((round) =>
		round.sections.flatMap((section) =>
			section.items.flatMap((item) => (item.kind === 'question' ? [item.key] : [])),
		),
	);
	const taken = new Set();
	const boxes = list.map((raw, i) => {
		const problem = problemOf(raw, live, taken);
		if (problem) throw new Error(`Box ${i + 1} ${problem}.`);
		raw.of.forEach((key) => taken.add(key));
		const of = [...raw.of].sort((a, b) => order.indexOf(a) - order.indexOf(b));
		const ids = of.map((key) => live.questions[key].id);
		const { round } = live.questions[of[0]];
		const blocks = [
			{
				kind: 'paragraph',
				text: `**${raw.tone === 'conflict' ? `Why these ${of.length === 2 ? 'two' : 'answers'} don’t agree.` : 'Why this answer isn’t enough yet.'}** ${raw.why}`,
			},
			...(raw.need ? [{ kind: 'paragraph', text: `**What we still need.** ${raw.need}` }] : []),
			...(raw.table ? [{ kind: 'table', head: raw.table.head, rows: raw.table.rows }] : []),
			{
				kind: 'list',
				items: raw.options.map(([name, meaning], at) => {
					const option = String.fromCharCode(97 + at);
					return {
						level: 0,
						ordered: false,
						text: `**(${option}) ${name}** ${meaning}`.trim(),
						option,
						part: null,
					};
				}),
			},
		];
		const question = { text: raw.text, blocks };
		return {
			key: `${round}:+${ids.join('+')}`,
			round,
			id: `Follow-up to ${listed(ids)}`,
			...question,
			options: optionKeys(question),
			cells: fillCells(question),
			hash: questionHash(question),
			of,
			tone: raw.tone,
			why: raw.why,
			need: raw.need ?? '',
		};
	});
	return boxes.sort((a, b) => order.indexOf(a.of[0]) - order.indexOf(b.of[0]));
}
