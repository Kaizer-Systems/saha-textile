/**
 * Reads the answers out of a CA questionnaire Word file that came back (see word.mjs for the tags). The file is from
 * outside, so it is read in memory only, XML is matched by pattern (no entity or DTD processing), and nothing in it is
 * run or followed.
 */
import { readZip } from './zip.mjs';
import { STATUS_CHOICES } from './word.mjs';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(text) {
	return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, name) => {
		if (name[0] === '#') {
			const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
			return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
		}
		return ENTITIES[name.toLowerCase()];
	});
}

/** The text a content control shows: its runs' text, line breaks as new lines; empty while it shows its hint. */
function shownText(properties, content) {
	if (/<w:showingPlcHdr\s*\/>/.test(properties)) return '';
	const parts = [];
	for (const match of content.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:br\s*\/>|<w:cr\s*\/>|<\/w:p>/g))
		parts.push(match[1] !== undefined ? unescapeXml(match[1]) : '\n');
	return parts.join('').replace(/\n+$/, '').trim();
}

/** Every content control in the document, as { tag, checked, text }. */
export function controlsOf(documentXml) {
	const controls = [];
	for (const match of documentXml.matchAll(/<w:sdt>([\s\S]*?)<\/w:sdt>/g)) {
		const body = match[1];
		const properties = /<w:sdtPr>([\s\S]*?)<\/w:sdtPr>/.exec(body)?.[1] ?? '';
		const content = /<w:sdtContent>([\s\S]*)<\/w:sdtContent>/.exec(body)?.[1] ?? '';
		const tag = /<w:tag w:val="([^"]*)"\s*\/>/.exec(properties)?.[1];
		if (!tag) continue;
		const box = /<w14:checked w14:val="([^"]*)"\s*\/>/.exec(properties);
		controls.push({
			tag: unescapeXml(tag),
			checked: box ? box[1] === '1' || box[1] === 'true' : null,
			text: shownText(properties, content),
		});
	}
	return controls;
}

/**
 * The answers in a returned file: whether the closing box is ticked, the name and date written there, each question's
 * ticked options, own answer, status and date or who, filled table cells, and what still needs a look.
 */
export function readAnswers(buffer) {
	const parts = readZip(buffer);
	const document = parts.get('word/document.xml');
	if (!document) throw new Error('not_a_word_file');
	const controls = controlsOf(document.toString('utf8'));
	const questions = new Map();
	const questionOf = (id) => {
		if (!questions.has(id))
			questions.set(id, { id, ticked: [], custom: [], note: '', status: '', when: '', cells: [] });
		return questions.get(id);
	};
	const done = { all: false, name: '', date: '' };
	for (const control of controls) {
		const [kind, id, ...rest] = control.tag.split('|');
		if (kind === 'done') {
			if (id === 'all') done.all = control.checked === true;
			else if (id === 'name') done.name = control.text;
			else if (id === 'date') done.date = control.text;
			continue;
		}
		if (!id) continue;
		const question = questionOf(id);
		if (kind === 'opt') {
			if (rest[1] === 'custom') question.custom.push(rest[0]);
			if (control.checked) question.ticked.push(rest[0]);
		} else if (kind === 'note') question.note = control.text;
		else if (kind === 'when') question.when = control.text;
		else if (kind === 'status')
			question.status = STATUS_CHOICES.find((choice) => choice.text === control.text)?.value ?? '';
		else if (kind === 'cell' && control.text)
			question.cells.push({ table: rest[0], row: rest[1], column: rest[2], text: control.text });
	}
	const list = [...questions.values()];
	return { done, questions: list, problems: problemsOf(list) };
}

/** What a reader of the returned answers should look at, question by question. */
export function problemsOf(questions) {
	const problems = [];
	for (const question of questions) {
		const answered = question.ticked.length > 0 || question.note || question.cells.length > 0;
		if (!answered) {
			problems.push({ id: question.id, problem: 'not_answered' });
			continue;
		}
		const byPart = new Map();
		for (const key of question.ticked) {
			const part = key.slice(0, -1);
			byPart.set(part, (byPart.get(part) ?? 0) + 1);
		}
		if ([...byPart.values()].some((count) => count > 1))
			problems.push({ id: question.id, problem: 'more_than_one_option' });
		if (question.ticked.some((key) => question.custom.includes(key)) && !question.note)
			problems.push({ id: question.id, problem: 'custom_without_answer' });
		if (!question.status) problems.push({ id: question.id, problem: 'no_status' });
		else if (question.status !== 'final' && !question.when)
			problems.push({
				id: question.id,
				problem: question.status === 'provisional' ? 'provisional_without_date' : 'out_of_scope_without_who',
			});
	}
	return problems;
}

const PROBLEM_WORDS = {
	not_answered: 'not answered',
	more_than_one_option: 'more than one option ticked',
	custom_without_answer: 'Custom ticked, but no answer written',
	no_status: 'no status chosen',
	provisional_without_date: 'Provisional, but no date written',
	out_of_scope_without_who: 'Out of scope, but no name of who should answer',
};

/** A plain report of the answers, for reading here. */
export function report(answers) {
	const lines = [];
	const answered = answers.questions.filter(
		(question) => !answers.problems.some((p) => p.id === question.id && p.problem === 'not_answered'),
	);
	lines.push(
		`Finished box ticked: ${answers.done.all ? 'yes' : 'no'}${answers.done.name ? ` (${answers.done.name}${answers.done.date ? `, ${answers.done.date}` : ''})` : ''}`,
	);
	lines.push(`Questions answered: ${answered.length} of ${answers.questions.length}`);
	lines.push('');
	for (const question of answers.questions) {
		const choice = question.ticked.length ? question.ticked.map((key) => `(${key})`).join(' ') : 'no option';
		const status = STATUS_CHOICES.find((item) => item.value === question.status)?.text ?? 'no status';
		lines.push(`${question.id}: ${choice} · ${status}${question.when ? ` · ${question.when}` : ''}`);
		if (question.note) lines.push(`  Answer: ${question.note.replace(/\n/g, ' / ')}`);
		for (const cell of question.cells)
			lines.push(`  Table ${cell.table}, row ${cell.row}, column ${cell.column}: ${cell.text}`);
	}
	if (answers.problems.length) {
		lines.push('');
		lines.push('To look at:');
		for (const problem of answers.problems) lines.push(`- ${problem.id}: ${PROBLEM_WORDS[problem.problem]}`);
	}
	return lines.join('\n');
}
