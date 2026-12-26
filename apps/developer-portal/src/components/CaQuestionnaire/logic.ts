/**
 * The live CA questionnaire's rules, with no React and no imports, so node:test can run them directly
 * (scripts/portal/ca-questionnaire-logic.test.mjs). The page (index.tsx) draws what these decide.
 *
 * Copies: answers live only in the portal service's SQLite file; this page keeps what the program last sent and the
 * person's own unsaved changes, and replaces both with each event the program pushes.
 */

export type Role = 'developer' | 'owner' | 'ca';
export type Status = 'final' | 'provisional' | 'out_of_scope';
export type Filter = 'all' | 'unanswered' | 'answered';

export interface ListItem {
	level: number;
	ordered: boolean;
	start?: number;
	text: string;
	option?: string;
	part?: string | null;
}
/** A picture and the line of what it shows. `src` is its desktop file; its other sizes are found by name. */
export interface Picture {
	kind: 'picture';
	src: string;
	alt: string;
	text: string;
}
export type Block =
	| { kind: 'paragraph'; text: string }
	| { kind: 'list'; items: ListItem[] }
	| { kind: 'table'; head: string[]; rows: string[][] }
	| Picture;
export interface Option {
	key: string;
	part: string | null;
	/** It asks for words of one's own ("Please write the rate"), so its tick alone says too little. */
	words: boolean;
}
export interface Question {
	key: string;
	round: string;
	id: string;
	text: string;
	blocks: Block[];
	options: Option[];
	cells: string[];
	hash: string;
}
/**
 * A follow-up box (approved brief, 26 Dec 2026): a question of its own around the questions `of`, in red where their
 * answers don't agree and in yellow where an answer needs more details. Its words come with the answers, not from the
 * round pages, because they describe the owner's answers and the repository is public.
 */
export interface Box extends Question {
	of: string[];
	tone: 'conflict' | 'more';
	why: string;
	need: string;
}
export type SectionItem =
	{ kind: 'subsection'; title: string } | { kind: 'block'; block: Block } | { kind: 'question'; key: string };
export interface Section {
	id: string;
	title: string;
	items: SectionItem[];
}
export interface Round {
	key: string;
	title: string;
	intro: Block[];
	sections: Section[];
}
export interface Links {
	moved: Record<string, string>;
	changes: Record<string, string>;
	replaces: Record<string, string[]>;
}
export interface LiveQuestions {
	rounds: Round[];
	questions: Record<string, Question>;
	links: Links;
}
/** What it takes to say whether a question is answered. */
export type Asked = Pick<LiveQuestions, 'questions' | 'links'>;
export interface Draft {
	ticked: string[];
	note: string;
	status: Status | null;
	statusNote: string;
	cells: Record<string, string>;
}
export interface Answer extends Draft {
	qkey: string;
	rev: number;
	qhash: string;
	by: Role;
	/** The login ID that saved it; empty for an answer from before people signed in with one. */
	who: string;
	at: string;
	from: 'pdf' | null;
}

export const EMPTY_DRAFT: Draft = { ticked: [], note: '', status: null, statusNote: '', cells: {} };

/** Whether an answer says anything: an option ticked, a note written or a cell filled in. */
export function hasContent(draft: Draft | undefined): boolean {
	if (!draft) return false;
	return (
		draft.ticked.length > 0 ||
		draft.note.trim() !== '' ||
		Object.values(draft.cells).some((value) => value.trim() !== '')
	);
}

/** The ticked option that asks for words, while the text box and the table are both empty; otherwise null. */
export function wordsMissing(question: Question, draft: Draft): Option | null {
	if (!hasContent(draft) || hasContent({ ...draft, ticked: [] })) return null;
	return question.options.find((option) => option.words && draft.ticked.includes(option.key)) ?? null;
}

/** That option in words: "Option (c), Another rule,", without the name when it is a whole sentence. */
export function optionName(question: Question, option: Option): string {
	const letter = option.key.slice((option.part ?? '').length);
	const words = question.blocks
		.flatMap((block) => (block.kind === 'list' ? block.items : []))
		.find((item) => `${item.part ?? ''}${item.option}` === option.key)?.text;
	const name = /^\*\*\(\w+\) (.+?)\*\*/
		.exec(words ?? '')?.[1]
		?.replace(/\s*\((?:Recommended|how our system)[^)]*\)/, '')
		.replace(/[.:]$/, '');
	return `Option (${letter})${option.part ? ` of part (${option.part})` : ''}${name && name.length <= 60 ? `, ${name},` : ''}`;
}

/**
 * Whether an answer is enough for its question: it says something, and an option that asks for words has them. The
 * answers of the filled PDF count as they were given: the form never asked again.
 */
export function isEnough(question: Question | undefined, answer: Answer | undefined): boolean {
	if (!question || !answer || !hasContent(answer)) return false;
	return answer.from === 'pdf' || !wordsMissing(question, answer);
}

/** Answered: a saved answer that is enough, or a question round 4 moved (nothing to answer in its own round). */
export function isAnswered(key: string, answers: Record<string, Answer>, live: Asked): boolean {
	return key in live.links.moved || isEnough(live.questions[key], answers[key]);
}

export function counts(
	keys: string[],
	answers: Record<string, Answer>,
	live: Asked,
): { all: number; answered: number; unanswered: number } {
	const answered = keys.filter((key) => isAnswered(key, answers, live)).length;
	return { all: keys.length, answered, unanswered: keys.length - answered };
}

/** The question keys of a section, or of a whole round, in page order. */
export function sectionKeys(section: Section): string[] {
	return section.items.flatMap((item) => (item.kind === 'question' ? [item.key] : []));
}
export function roundKeys(round: Round): string[] {
	return round.sections.flatMap(sectionKeys);
}

/**
 * Whether a card shows under the switch. A card someone is changing stays where it is (it leaves Unanswered only once
 * saved), and so does a card held for its "saved and moved" line.
 */
export function shows(
	key: string,
	filter: Filter,
	answers: Record<string, Answer>,
	live: Asked,
	held: ReadonlySet<string>,
): boolean {
	if (filter === 'all' || held.has(key)) return true;
	return isAnswered(key, answers, live) === (filter === 'answered');
}

/** The questions with the boxes among them, each before the first of its own questions. */
export function withBoxes(live: LiveQuestions, boxes: Box[]): LiveQuestions {
	if (!boxes.length) return live;
	return {
		...live,
		questions: { ...live.questions, ...Object.fromEntries(boxes.map((box) => [box.key, box])) },
		rounds: live.rounds.map((round) => ({
			...round,
			sections: round.sections.map((section) => ({
				...section,
				items: section.items.flatMap((item): SectionItem[] => {
					const own = item.kind === 'question' ? boxes.filter((box) => box.of[0] === item.key) : [];
					return [...own.map((box): SectionItem => ({ kind: 'question', key: box.key })), item];
				}),
			})),
		})),
	};
}

/**
 * Where a question stands on the page. While its box shows, it is drawn inside the box: nothing is left at its own
 * place right under the box, and any other place gets one line pointing up. Without its box it is a card of its own:
 * under Answered while the box is still open, and under Unanswered once the box is answered and it is not.
 */
export function spotOf(key: string, boxes: Box[], showing: (key: string) => boolean): 'card' | 'inside' | 'pointer' {
	const box = boxes.find((one) => one.of.includes(key));
	if (!box || !showing(box.key)) return 'card';
	return box.of[0] === key ? 'inside' : 'pointer';
}

/**
 * What a section shows under the switch, in page order. With every question showing, everything the round page says is
 * there, a section that only tells something included. Otherwise each question that shows brings the texts before it:
 * the section's opening once, and the heading it stands under; a heading with nothing showing under it stays away.
 */
export function sectionParts(section: Section, filter: Filter, visible: (key: string) => boolean): SectionItem[] {
	if (filter === 'all') return section.items;
	const parts: SectionItem[] = [];
	let opening: SectionItem[] = [];
	let under: SectionItem[] = [];
	for (const item of section.items) {
		if (item.kind === 'subsection') under = [item];
		else if (item.kind === 'block') (under.length ? under : opening).push(item);
		else if (visible(item.key)) {
			parts.push(...opening, ...under, item);
			opening = [];
			under = [];
		}
	}
	return parts;
}

/** A draft from a saved answer, or an empty one. */
export function draftOf(answer: Answer | undefined): Draft {
	if (!answer) return { ...EMPTY_DRAFT, cells: {} };
	return {
		ticked: [...answer.ticked],
		note: answer.note,
		status: answer.status,
		statusNote: answer.statusNote,
		cells: { ...answer.cells },
	};
}

/** Whether a draft differs from what is saved (cells compared without empty ones). */
export function differs(draft: Draft, answer: Answer | undefined): boolean {
	const saved = draftOf(answer);
	const filled = (cells: Record<string, string>) =>
		JSON.stringify(
			Object.entries(cells)
				.filter(([, value]) => value !== '')
				.sort(([a], [b]) => (a < b ? -1 : 1)),
		);
	return (
		[...draft.ticked].sort().join() !== [...saved.ticked].sort().join() ||
		draft.note !== saved.note ||
		draft.status !== saved.status ||
		draft.statusNote !== saved.statusNote ||
		filled(draft.cells) !== filled(saved.cells)
	);
}

/** Ticking an option: one per part (or one in all when the question has no parts); ticking it again clears it. */
export function tick(question: Question, ticked: string[], key: string): string[] {
	const option = question.options.find((candidate) => candidate.key === key);
	if (!option) return ticked;
	if (ticked.includes(key)) return ticked.filter((other) => other !== key);
	const samePart = new Set(question.options.filter((other) => other.part === option.part).map((other) => other.key));
	return [...ticked.filter((other) => !samePart.has(other)), key];
}

const LABELS: Record<Role, string> = { developer: 'the developer', owner: 'the owner', ca: 'the CA' };
const NAMES: Record<Role, string> = { developer: 'Developer', owner: 'Owner', ca: 'CA' };
const STATUSES: Record<Status, string> = { final: 'Final', provisional: 'Provisional', out_of_scope: 'Out of scope' };
export const STATUS_ORDER: Status[] = ['final', 'provisional', 'out_of_scope'];

export function roleLabel(role: Role): string {
	return LABELS[role];
}
export function roleName(role: Role): string {
	return NAMES[role];
}
/** A person's words with their login ID behind them, when there is one: "the CA (ca@example.com)". */
export function named(words: string, who: string): string {
	return who ? `${words} (${who})` : words;
}
export function statusLabel(status: Status): string {
	return STATUSES[status];
}

/** Answers someone was writing when the portal locked, kept in their own tab until they are back. */
export interface Unsaved {
	who: string;
	drafts: Record<string, Draft>;
	bases: Record<string, number | null>;
}

/**
 * The unsaved answers to put back after the PIN: only for the same login, only for questions that still exist, and with
 * the answer someone else saved meanwhile, if any, so that the card asks which one to keep.
 */
export function restored(
	kept: string | null,
	who: string,
	questions: Record<string, unknown>,
	answers: Record<string, Answer>,
): (Omit<Unsaved, 'who'> & { conflicts: Record<string, Answer> }) | null {
	let unsaved: Unsaved | null;
	try {
		unsaved = JSON.parse(kept ?? 'null') as Unsaved | null;
	} catch {
		return null;
	}
	if (unsaved?.who !== who) return null;
	const drafts = Object.fromEntries(Object.entries(unsaved.drafts).filter(([key]) => key in questions));
	const bases = Object.fromEntries(Object.keys(drafts).map((key) => [key, unsaved.bases[key] ?? null]));
	const conflicts = Object.fromEntries(
		Object.entries(answers).filter(([key, answer]) => key in drafts && answer.rev !== bases[key]),
	);
	return { drafts, bases, conflicts };
}

/** "Also here now": the other roles with the page open, in words. */
export function hereLabel(here: Role[], me: Role): string {
	const others = Array.from(new Set(here))
		.filter((role) => role !== me)
		.map(roleLabel);
	if (others.length === 0) return 'nobody else';
	const last = String(others.pop());
	return others.length ? `${others.join(', ')} and ${last}` : last;
}

/** "23 Dec, 16:02" in India time. */
export function when(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	const part = Object.fromEntries(
		new Intl.DateTimeFormat('en-GB', {
			timeZone: 'Asia/Kolkata',
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
		})
			.formatToParts(date)
			.map((one) => [one.type, one.value]),
	);
	return `${part.day} ${part.month}, ${part.hour}:${part.minute}`;
}

/** The day only: "18 Dec". */
export function day(iso: string): string {
	return when(iso).replace(/,.*$/, '');
}

/** The same picture for a smaller screen (its files: scripts/ca-questionnaire/pictures.mjs). */
export function pictureFor(size: 'tablet' | 'phone', src: string): string {
	return src.replace(/-desktop\.webp$/, `-${size}.webp`);
}

/** The picture at `at` with those right after it, which are drawn as one row; none when the one before began the row. */
export function rowOf(blocks: Block[], at: number): Picture[] {
	if (blocks[at - 1]?.kind === 'picture') return [];
	const row: Picture[] = [];
	for (const block of blocks.slice(at)) {
		if (block.kind !== 'picture') break;
		row.push(block);
	}
	return row;
}

/** The questionnaire's inline marks as HTML, everything else escaped: **bold**, `code`, [text](link) as its text. */
export function inline(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

/** A history line in words: "chose (a), Final, wrote “…”". */
export function described(entry: { ticked: string[]; note: string; status: Status | null }): string {
	const parts = [
		entry.ticked.length ? `chose ${entry.ticked.map((key) => `(${key})`).join(' and ')}` : 'chose no option',
	];
	if (entry.status) parts.push(statusLabel(entry.status));
	if (entry.note.trim()) parts.push(`wrote “${entry.note.trim()}”`);
	return parts.join(', ');
}
