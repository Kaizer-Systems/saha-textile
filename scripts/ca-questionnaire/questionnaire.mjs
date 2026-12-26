/**
 * Reads a CA questionnaire page (docs/engineering-live-context/tax-compliance-questionnaire-round-2.mdx) into the parts
 * the Word form needs: sections, sub-sections, questions, their context (paragraphs, tables, lists) and their lettered
 * options. Hidden notes (`{/* … *\/}`) and the page header never reach the CA.
 *
 * A question starts with a bold id at the head of a paragraph (**A1.1**, **A2.9, question 5**, **D1.1–D1.2**, **F3**).
 * An option is a list item starting with a bold letter in brackets (**(a) …**). A paragraph "(i) …" starts a part: the
 * options under it belong to that part, so one question can ask two things (B4.3).
 *
 * A picture is a paragraph whose first line is an image linked to itself; the lines under it are what it shows
 * (W1.18). Its files and their names are in pictures.mjs.
 */
import { PICTURE } from './pictures.mjs';

const QUESTION =
	/^\*\*([A-Z][0-9]+(?:\.[0-9]+)?(?:[–-][A-Z]?[0-9]+(?:\.[0-9]+)?)?(?:, (?:[A-Z][0-9]+(?:\.[0-9]+)?|question [0-9]+))?)\*\*\s*/;
const OPTION = /^\*\*\(([a-z])\)\s*/;
const PART = /^\(([ivx]+)\)\s+/;
const IMAGE = /^\[!\[([^\]]*)\]\(([^)\s]+)\)\]\(\2\)$/;

/** The page without its header and hidden notes. */
export function visibleText(source) {
	let text = source.replace(/^---\n[\s\S]*?\n---\n/, '');
	text = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
	return text;
}

/** Splits the page into blocks: headings, rules, tables, lists, pictures and paragraphs. */
export function blocks(text) {
	const lines = text.split('\n');
	const out = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (!line.trim()) {
			index++;
			continue;
		}
		const heading = /^(#{2,3})\s+(.*)$/.exec(line);
		if (heading) {
			out.push({ kind: heading[1].length === 2 ? 'section' : 'subsection', text: heading[2].trim() });
			index++;
			continue;
		}
		if (/^-{3,}\s*$/.test(line)) {
			out.push({ kind: 'rule' });
			index++;
			continue;
		}
		if (line.startsWith('|')) {
			const rows = [];
			while (index < lines.length && lines[index].startsWith('|')) rows.push(lines[index++]);
			out.push(table(rows));
			continue;
		}
		if (listMarker(line)) {
			const items = [];
			while (index < lines.length && lines[index].trim()) {
				const current = lines[index];
				const marker = listMarker(current);
				if (marker) items.push({ ...marker, text: marker.text });
				else items[items.length - 1].text += ` ${current.trim()}`;
				index++;
			}
			out.push({ kind: 'list', items });
			continue;
		}
		const paragraph = [];
		while (
			index < lines.length &&
			lines[index].trim() &&
			!listMarker(lines[index]) &&
			!lines[index].startsWith('|')
		)
			paragraph.push(lines[index++].trim());
		const image = IMAGE.exec(paragraph[0]);
		if (image) out.push({ kind: 'picture', alt: image[1], src: image[2], text: paragraph.slice(1).join(' ') });
		else out.push({ kind: 'paragraph', text: paragraph.join(' ') });
	}
	return out;
}

function listMarker(line) {
	const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
	if (bullet) return { level: bullet[1].length >= 2 ? 1 : 0, ordered: false, text: bullet[2] };
	const number = /^(\s*)([0-9]+)\.\s+(.*)$/.exec(line);
	if (number)
		return { level: number[1].length >= 2 ? 1 : 0, ordered: true, start: Number(number[2]), text: number[3] };
	return null;
}

function table(rows) {
	const cells = (row) =>
		row
			.trim()
			.replace(/^\|/, '')
			.replace(/\|$/, '')
			.split('|')
			.map((cell) => cell.trim());
	const body = rows.filter((row) => !/^\|\s*:?-{3,}/.test(row));
	return { kind: 'table', head: cells(body[0]), rows: body.slice(1).map(cells) };
}

/**
 * The questionnaire: an opening (what comes before the first section) and sections, each with optional sub-sections
 * and questions. Every question keeps its blocks in order; options are list items marked `option` with their part.
 */
export function readQuestionnaire(source) {
	const all = blocks(visibleText(source));
	const intro = [];
	const sections = [];
	let section = null;
	let question = null;
	let part = null;
	for (const block of all) {
		if (block.kind === 'section') {
			section = { title: block.text, items: [] };
			sections.push(section);
			question = null;
			continue;
		}
		if (block.kind === 'rule') continue;
		if (!section) {
			intro.push(block);
			continue;
		}
		if (block.kind === 'subsection') {
			section.items.push({ kind: 'subsection', title: block.text });
			question = null;
			continue;
		}
		if (block.kind === 'paragraph') {
			const id = QUESTION.exec(block.text);
			if (id) {
				question = { kind: 'question', id: id[1], text: block.text.slice(id[0].length), blocks: [] };
				section.items.push(question);
				part = null;
				continue;
			}
			const startsPart = question && PART.exec(block.text);
			if (startsPart) part = startsPart[1];
		}
		if (block.kind === 'list' && question) {
			const items = block.items.map((item) => {
				const option = item.level === 0 && !item.ordered && OPTION.exec(item.text);
				return option ? { ...item, option: option[1], part } : item;
			});
			question.blocks.push({ ...block, items });
			continue;
		}
		if (question) question.blocks.push(block);
		else section.items.push(block);
	}
	return { intro, sections };
}

/** Every question in reading order. */
export function questionsOf(questionnaire) {
	return questionnaire.sections.flatMap((section) => section.items.filter((item) => item.kind === 'question'));
}

/** The options of a question, as { part, letter } in order. */
export function optionsOf(question) {
	return question.blocks
		.filter((block) => block.kind === 'list')
		.flatMap((block) => block.items.filter((item) => item.option))
		.map((item) => ({ part: item.part, letter: item.option }));
}

/** Every picture in reading order. */
export function picturesOf(questionnaire) {
	return [
		...questionnaire.intro,
		...questionnaire.sections.flatMap((section) =>
			section.items.flatMap((item) => (item.kind === 'question' ? item.blocks : [item])),
		),
	].filter((block) => block.kind === 'picture');
}

/**
 * What would make the form unreliable to read back: a question id used twice, or two options with the same part and
 * letter in one question; and a picture that some reader would not get: a name its other sizes can't be found by, or
 * no words for someone who can't see it. An empty list means the form can be built.
 */
export function problemsOf(questionnaire) {
	const problems = [];
	for (const picture of picturesOf(questionnaire)) {
		if (!PICTURE.test(picture.src)) problems.push(`picture ${picture.src} is not named as pictures.mjs asks`);
		if (!picture.alt || !picture.text) problems.push(`picture ${picture.src} has no words for what it shows`);
	}
	const seen = new Set();
	for (const question of questionsOf(questionnaire)) {
		if (seen.has(question.id)) problems.push(`question ${question.id} appears twice`);
		seen.add(question.id);
		const keys = new Set();
		for (const option of optionsOf(question)) {
			const key = `${option.part ?? ''}${option.letter}`;
			if (keys.has(key)) problems.push(`question ${question.id} has option ${key} twice`);
			keys.add(key);
		}
	}
	return problems;
}
