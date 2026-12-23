import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { type AccessCheck, fromThisComputer } from './access.js';
import type { EventHub } from './events.js';
import { type Question, type QuestionsFile, cellProblem, tickProblem } from './questions.js';
import { ROLE_LABELS, type Settings, messageOf } from './settings.js';
import { type AnswersStore, type Person, STATUSES } from './store.js';
import { exportAll, flatten, importProblems, transferSchema, unknownQuestions } from './transfer.js';
import { type WordCode, questionnaireOf, wordAnswers } from './word-export.js';

/** The largest POST body taken. */
export const BODY_LIMIT = 64 * 1024;
/** The largest import taken (`POST /live/import`, a whole answers file). */
export const IMPORT_LIMIT = 5 * 1024 * 1024;
/** Who a request from this computer is, when PORTAL_ANSWERS_ALLOW_LOCAL=1: the developer (no email is known). */
export const THIS_COMPUTER: Person = { email: 'this computer', role: 'developer' };
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Dates in file names are the business's own (India). */
const DAY = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Kolkata',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
});

export interface AppDeps {
	settings: Settings;
	questions: QuestionsFile;
	store: AnswersStore;
	hub: EventHub;
	/** Null when Cloudflare Access is off. */
	access: AccessCheck | null;
	word: () => Promise<WordCode>;
	now: () => Date;
	log: (line: string) => void;
}

/** An answer the program gives on purpose: `{ error, message }` (plus anything in `extra`) with its status. */
class Refusal {
	constructor(
		readonly status: number,
		readonly error: string,
		readonly message: string,
		readonly extra: Record<string, unknown> = {},
	) {}
}
const INTERNAL = new Refusal(500, 'internal', 'Something went wrong. Try again.');

interface Context {
	req: IncomingMessage;
	res: ServerResponse;
	url: URL;
	person: Person;
}
type Handler = (context: Context) => Promise<void> | void;

const qkeySchema = z.string().min(1).max(100);
const saveBody = z.strictObject({
	qkey: qkeySchema,
	baseRev: z.number().int().min(1).nullable(),
	ticked: z.array(z.string().min(1).max(16)).max(64),
	note: z.string().max(8000),
	status: z.enum(STATUSES).nullable(),
	statusNote: z.string().max(200),
	cells: z.record(z.string().min(1).max(64), z.string().max(500)),
	qhash: z.string().min(1).max(128),
});
const undoBody = z.strictObject({ qkey: qkeySchema, rev: z.number().int().min(1) });
const commentBody = z.strictObject({
	qkey: qkeySchema,
	text: z.string().trim().min(1).max(4000),
	replyTo: z.number().int().min(1).nullable().optional(),
});
const resolveBody = z.strictObject({ id: z.number().int().min(1) });

function headerOf(req: IncomingMessage, name: string): string | undefined {
	const value = req.headers[name];
	return typeof value === 'string' ? value : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
	res.end(JSON.stringify(body));
}

/** The body, or null once it passes `limit` (the rest is read and dropped). */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
	return new Promise((done, fail) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size <= limit) chunks.push(chunk);
		});
		req.on('end', () => done(size <= limit ? Buffer.concat(chunks) : null));
		req.on('error', fail);
	});
}

/**
 * The answers program's routes, all under /live/ (JSON, never cached). Every request but `GET /live/health` must be
 * signed in: by Cloudflare Access (an email on PORTAL_ANSWERS_PEOPLE), or from this computer on the Mac. Nobody's email
 * is ever answered: people are shown by role.
 */
export function createHandler(deps: AppDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
	const at = () => deps.now().toISOString();

	async function identify(req: IncomingMessage): Promise<Person> {
		if (deps.settings.allowLocal && fromThisComputer(req.headers)) return THIS_COMPUTER;
		const verdict = deps.access === null ? ({ kind: 'missing' } as const) : await deps.access.check(req.headers);
		if (verdict.kind === 'missing')
			throw new Refusal(401, 'signed_out', 'Sign in through Cloudflare Access first.');
		if (verdict.kind === 'invalid')
			throw new Refusal(401, 'sign_in_invalid', 'The Cloudflare Access sign-in is not valid. Sign in again.');
		const email = verdict.email.toLowerCase();
		const role = deps.settings.people.get(email);
		if (role === undefined)
			throw new Refusal(
				403,
				'not_on_list',
				'This sign-in is not on the list of people who answer these questions.',
			);
		return { email, role };
	}

	/** A POST from another site is refused: its Origin, when sent, must be this host (or the portal's dev server). */
	function originAllowed(req: IncomingMessage): boolean {
		const origin = headerOf(req, 'origin');
		if (origin === undefined || origin === deps.settings.devOrigin) return true;
		try {
			return new URL(origin).host === req.headers.host;
		} catch {
			return false;
		}
	}

	async function jsonBody<T extends z.ZodType>(
		req: IncomingMessage,
		schema: T,
		limit: number = BODY_LIMIT,
	): Promise<z.infer<T>> {
		const type = headerOf(req, 'content-type')?.split(';', 1).join('').trim().toLowerCase();
		if (type !== 'application/json')
			throw new Refusal(415, 'content_type', 'Send the body as JSON (content-type: application/json).');
		if (headerOf(req, 'x-portal-answers') !== '1')
			throw new Refusal(403, 'header', 'The x-portal-answers: 1 header is missing.');
		if (!originAllowed(req)) throw new Refusal(403, 'origin', 'This address takes changes from its own site only.');
		const raw = await readBody(req, limit);
		if (raw === null) throw new Refusal(413, 'too_large', `The body is larger than ${limit / 1024} KB.`);
		let value: unknown;
		try {
			value = JSON.parse(raw.toString('utf8'));
		} catch {
			throw new Refusal(400, 'bad_json', 'The body is not JSON.');
		}
		const parsed = schema.safeParse(value);
		if (!parsed.success) throw new Refusal(400, 'invalid', z.prettifyError(parsed.error));
		return parsed.data;
	}

	function questionOf(qkey: string): Question {
		const question = deps.questions.questions[qkey];
		if (question === undefined) throw new Refusal(404, 'no_question', 'There is no such question.');
		return question;
	}

	function developerOnly(person: Person): void {
		if (person.role !== 'developer')
			throw new Refusal(403, 'developer_only', 'Only the developer can download or import the answers.');
	}

	/** Pushes a comment's new counts to every open stream. */
	function commentEvent(seq: number, qkey: string, counts: unknown): void {
		deps.hub.send('comment', { seq, qkey, counts });
	}

	const routes = new Map<string, Handler>([
		[
			'GET /live/me',
			({ res, person }) => sendJson(res, 200, { role: person.role, label: ROLE_LABELS[person.role] }),
		],
		['GET /live/state', ({ res }) => sendJson(res, 200, { ...deps.store.state(), here: deps.hub.here() })],
		[
			'POST /live/answers',
			async ({ req, res, person }) => {
				const body = await jsonBody(req, saveBody);
				const question = questionOf(body.qkey);
				const problem = tickProblem(question, body.ticked) ?? cellProblem(question, body.cells);
				if (problem !== null) throw new Refusal(400, 'invalid', problem);
				if (body.qhash !== question.hash)
					throw new Refusal(
						409,
						'reworded',
						'The question was reworded after you opened it. Read it again, then save.',
					);
				const { ticked, note, status, statusNote, cells, qhash } = body;
				const content = { ticked, note, status, statusNote, cells, qhash };
				const result = deps.store.save(body.qkey, body.baseRev, content, person, at());
				if (result.kind === 'conflict')
					throw new Refusal(409, 'conflict', 'Someone saved this answer first. Theirs is shown now.', {
						current: result.current,
					});
				deps.hub.send('answer', { seq: result.seq, answer: result.answer });
				sendJson(res, 200, { answer: result.answer });
			},
		],
		[
			'POST /live/answers/undo',
			async ({ req, res, person }) => {
				const body = await jsonBody(req, undoBody);
				const question = questionOf(body.qkey);
				const result = deps.store.undo(body.qkey, body.rev, person, at(), question.hash);
				if (result.kind === 'conflict')
					throw new Refusal(409, 'conflict', 'Someone saved this answer after you. Theirs is shown now.', {
						current: result.current,
					});
				if (result.kind === 'not_undoable')
					throw new Refusal(409, 'not_undoable', 'Only your own last save can be undone.');
				deps.hub.send('answer', { seq: result.seq, answer: result.answer });
				sendJson(res, 200, { answer: result.answer });
			},
		],
		[
			'GET /live/history',
			({ res, url }) =>
				sendJson(res, 200, deps.store.history(questionOf(url.searchParams.get('qkey') ?? '').key)),
		],
		[
			'GET /live/comments',
			({ res, url }) =>
				sendJson(res, 200, deps.store.comments(questionOf(url.searchParams.get('qkey') ?? '').key)),
		],
		[
			'POST /live/comments',
			async ({ req, res, person }) => {
				const body = await jsonBody(req, commentBody);
				const { key } = questionOf(body.qkey);
				const result = deps.store.addComment(key, body.text, body.replyTo ?? null, person, at());
				if (result.kind === 'no_parent')
					throw new Refusal(404, 'no_comment', 'The comment you reply to is not on this question.');
				commentEvent(result.seq, key, result.counts);
				sendJson(res, 200, { comment: result.comment });
			},
		],
		[
			'POST /live/comments/resolve',
			async ({ req, res, person }) => {
				const body = await jsonBody(req, resolveBody);
				const result = deps.store.resolveComment(body.id, person, at());
				if (result.kind === 'missing') throw new Refusal(404, 'no_comment', 'There is no such comment.');
				if (result.seq !== null) commentEvent(result.seq, result.qkey, result.counts);
				sendJson(res, 200, { comment: result.comment });
			},
		],
		['GET /live/events', ({ res, person }) => deps.hub.open(res, person.role)],
		[
			'GET /live/download.json',
			({ res, person }) => {
				developerOnly(person);
				const now = deps.now();
				res.writeHead(200, {
					'content-type': 'application/json; charset=utf-8',
					'content-disposition': `attachment; filename="saha-textile-ca-answers-${DAY.format(now)}.json"`,
				});
				res.end(JSON.stringify(exportAll(deps.store, deps.questions, now), null, '\t'));
			},
		],
		[
			'POST /live/import',
			async ({ req, res, person }) => {
				developerOnly(person);
				const data = flatten(await jsonBody(req, transferSchema, IMPORT_LIMIT));
				const unknown = unknownQuestions(data, deps.questions);
				if (unknown.length > 0)
					throw new Refusal(
						404,
						'no_question',
						`${unknown.length} questions in the file are not on the page (${unknown.join(', ')}); nothing was imported.`,
					);
				const problems = importProblems(data);
				if (problems.length > 0)
					throw new Refusal(400, 'invalid', `${problems.join('; ')}; nothing was imported.`);
				const result = deps.store.importAll(data, at());
				if (result.kind === 'not_empty')
					throw new Refusal(
						409,
						'not_empty',
						'This server already holds answers, history or comments; nothing was imported.',
					);
				sendJson(res, 200, { imported: result.counts });
			},
		],
		[
			'GET /live/download.docx',
			async ({ res, url, person }) => {
				developerOnly(person);
				const key = url.searchParams.get('round');
				const round = deps.questions.rounds.find((candidate) => candidate.key === key);
				if (round === undefined)
					throw new Refusal(
						400,
						'invalid',
						`round is one of ${deps.questions.rounds.map((candidate) => candidate.key).join(', ')}.`,
					);
				const code = await deps.word();
				const day = DAY.format(deps.now());
				const file = code.buildWord(questionnaireOf(round, deps.questions.questions), {
					title: `Saha Textile: questions for the CA, ${round.title.toLowerCase()} (answers on ${day})`,
					answers: wordAnswers(round, deps.questions.questions, deps.store.state().answers),
				});
				res.writeHead(200, {
					'content-type': DOCX,
					'content-disposition': `attachment; filename="saha-textile-ca-answers-${round.key}-${day}.docx"`,
				});
				res.end(file);
			},
		],
	]);
	const paths = new Set([...routes.keys()].map((key) => key.slice(key.indexOf(' ') + 1)));

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const url = new URL(`${req.url}`, 'http://portal-answers.invalid');
		const fromDevServer = headerOf(req, 'origin') === deps.settings.devOrigin;
		res.setHeader('cache-control', 'no-store');
		res.setHeader('x-content-type-options', 'nosniff');
		if (fromDevServer) {
			res.setHeader('access-control-allow-origin', `${deps.settings.devOrigin}`);
			res.setHeader('vary', 'Origin');
		}
		if (req.method === 'GET' && url.pathname === '/live/health') {
			res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
			res.end('ok');
			return;
		}
		if (req.method === 'OPTIONS') {
			if (!fromDevServer) throw new Refusal(403, 'origin', 'This address takes requests from its own site only.');
			res.writeHead(204, {
				'access-control-allow-methods': 'GET, POST',
				'access-control-allow-headers': 'content-type, x-portal-answers',
				'access-control-max-age': '600',
			});
			res.end();
			return;
		}
		const person = await identify(req);
		const handler = routes.get(`${req.method} ${url.pathname}`);
		if (handler === undefined)
			throw paths.has(url.pathname)
				? new Refusal(405, 'method', 'This address does not take that method.')
				: new Refusal(404, 'not_found', 'There is nothing at this address.');
		await handler({ req, res, url, person });
	}

	return async (req, res) => {
		try {
			await handle(req, res);
		} catch (error) {
			const refusal = error instanceof Refusal ? error : null;
			if (refusal === null)
				deps.log(`Portal answers: ${req.method} ${`${req.url}`.split('?')[0]} failed: ${messageOf(error)}`);
			if (res.headersSent) {
				res.end();
				return;
			}
			const answer = refusal ?? INTERNAL;
			sendJson(res, answer.status, { error: answer.error, message: answer.message, ...answer.extra });
		}
	};
}
