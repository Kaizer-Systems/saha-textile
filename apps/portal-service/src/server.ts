import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import { fromThisComputer } from './access.js';
import type { Door } from './door.js';
import type { EventHub } from './events.js';
import { INTERNAL, Refusal, headerOf, jsonBody, sendJson } from './http.js';
import type { LoginsStore } from './logins-store.js';
import { type Login, ROLE_LABELS } from './logins.js';
import { type Question, type QuestionsFile, cellProblem, tickProblem, withBoxes } from './questions.js';
import { type Settings, messageOf } from './settings.js';
import { type AnswersStore, type Person, STATUSES } from './store.js';
import { exportAll, flatten, importProblems, transferSchema, unknownQuestions } from './transfer.js';
import { type WordCode, questionnaireOf, wordAnswers } from './word-export.js';

/** The largest import taken (`POST /live/import`, a whole answers file). */
export const IMPORT_LIMIT = 5 * 1024 * 1024;
/**
 * Who a request from this computer is when nobody is signed in and PORTAL_ANSWERS_ALLOW_LOCAL=1 (the portal's dev server,
 * which has no sign-in): the developer, with no login to name.
 */
export const THIS_COMPUTER: Person = { email: 'this computer', role: 'developer', login: '' };
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Dates in file names are the business's own (India). */
const DAY = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Kolkata',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
});

/** The questionnaire: its questions and its answers file. */
export interface Questionnaire {
	questions: QuestionsFile;
	store: AnswersStore;
}

export interface AppDeps {
	settings: Settings;
	door: Door;
	logins: LoginsStore;
	/** Null when its questions or its answers could not be opened: the sign-in still works, and /live/ says so. */
	questionnaire: Questionnaire | null;
	hub: EventHub;
	word: () => Promise<WordCode>;
	now: () => Date;
	log: (line: string) => void;
}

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

const personOf = ({ email, role, id }: Login): Person => ({ email, role, login: id });

/**
 * The program's routes: the portal's sign-in under /__portal/ (door.ts) and the questionnaire under /live/ (JSON, never
 * cached). Every /live/ request but the health check comes from someone signed in to the portal, whose login ID and role
 * go with each answer and comment. Emails are kept, never answered (an owner's or CA's login ID may itself be one).
 */
export function createHandler(deps: AppDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
	const live = deps.questionnaire === null ? null : liveRoutes(deps, deps.questionnaire);

	async function identify(req: IncomingMessage, route: string): Promise<Person> {
		const session = deps.door.session(req);
		if (session.kind === 'none' && deps.settings.allowLocal && fromThisComputer(req.headers)) return THIS_COMPUTER;
		const visitor = await deps.door.visitor(req);
		if (session.kind === 'open' && deps.door.mayUse(visitor, session.login)) return personOf(session.login);
		// `pnpm portal:answers send` comes with the developer's own Access sign-in and no browser, so no session.
		const sender = visitor === null || route !== 'POST /live/import' ? null : deps.logins.find(visitor.email);
		if (sender?.role === 'developer') return personOf(sender);
		throw new Refusal(401, 'signed_out', 'Sign in to the portal first.');
	}

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const url = new URL(`${req.url}`, 'http://portal-service.invalid');
		const fromDevServer = headerOf(req, 'origin') === deps.settings.devOrigin;
		res.setHeader('cache-control', 'no-store');
		res.setHeader('x-content-type-options', 'nosniff');
		if (url.pathname.startsWith('/__portal/')) return deps.door.handle(req, res, url.pathname);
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
		const route = `${req.method} ${url.pathname}`;
		const person = await identify(req, route);
		if (live === null)
			throw new Refusal(503, 'closed', 'The questionnaire cannot be opened now. The rest of the portal works.');
		const handler = live.get(route);
		if (handler === undefined)
			throw [...live.keys()].some((key) => key.endsWith(` ${url.pathname}`))
				? new Refusal(405, 'method', 'This address does not take that method.')
				: new Refusal(404, 'not_found', 'There is nothing at this address.');
		if (req.method === 'POST') deps.door.used(req);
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

/** What /live/ answers, by method and address, to someone signed in. */
function liveRoutes(deps: AppDeps, { questions, store }: Questionnaire): Map<string, Handler> {
	const at = () => deps.now().toISOString();
	/** The page's questions and the follow-up boxes, read again each time: the Mac's command may have changed them. */
	const all = () => withBoxes(questions, store.boxes());

	/** A change's body, as the questionnaire's page sends it. */
	const body = <T extends z.ZodType>(req: IncomingMessage, schema: T, limit?: number): Promise<z.infer<T>> =>
		jsonBody(req, schema, { header: ['x-portal-answers', '1'], devOrigin: deps.settings.devOrigin, limit });

	function questionOf(qkey: string): Question {
		const question = all().questions[qkey];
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

	return new Map<string, Handler>([
		[
			'GET /live/me',
			({ res, person }) =>
				sendJson(res, 200, { role: person.role, label: ROLE_LABELS[person.role], who: person.login }),
		],
		['GET /live/state', ({ res }) => sendJson(res, 200, { ...store.state(), here: deps.hub.here() })],
		[
			'POST /live/answers',
			async ({ req, res, person }) => {
				const sent = await body(req, saveBody);
				const question = questionOf(sent.qkey);
				const problem = tickProblem(question, sent.ticked) ?? cellProblem(question, sent.cells);
				if (problem !== null) throw new Refusal(400, 'invalid', problem);
				if (sent.qhash !== question.hash)
					throw new Refusal(
						409,
						'reworded',
						'The question was reworded after you opened it. Read it again, then save.',
					);
				const { ticked, note, status, statusNote, cells, qhash } = sent;
				const content = { ticked, note, status, statusNote, cells, qhash };
				const result = store.save(sent.qkey, sent.baseRev, content, person, at());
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
				const sent = await body(req, undoBody);
				const question = questionOf(sent.qkey);
				const result = store.undo(sent.qkey, sent.rev, person, at(), question.hash);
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
			({ res, url }) => sendJson(res, 200, store.history(questionOf(url.searchParams.get('qkey') ?? '').key)),
		],
		[
			'GET /live/comments',
			({ res, url }) => sendJson(res, 200, store.comments(questionOf(url.searchParams.get('qkey') ?? '').key)),
		],
		[
			'POST /live/comments',
			async ({ req, res, person }) => {
				const sent = await body(req, commentBody);
				const { key } = questionOf(sent.qkey);
				const result = store.addComment(key, sent.text, sent.replyTo ?? null, person, at());
				if (result.kind === 'no_parent')
					throw new Refusal(404, 'no_comment', 'The comment you reply to is not on this question.');
				commentEvent(result.seq, key, result.counts);
				sendJson(res, 200, { comment: result.comment });
			},
		],
		[
			'POST /live/comments/resolve',
			async ({ req, res, person }) => {
				const sent = await body(req, resolveBody);
				const result = store.resolveComment(sent.id, person, at());
				if (result.kind === 'missing') throw new Refusal(404, 'no_comment', 'There is no such comment.');
				if (result.seq !== null) commentEvent(result.seq, result.qkey, result.counts);
				sendJson(res, 200, { comment: result.comment });
			},
		],
		[
			'GET /live/events',
			({ req, res, person }) =>
				deps.hub.open(
					res,
					person.role,
					() => person === THIS_COMPUTER || deps.door.session(req).kind === 'open',
				),
		],
		[
			'GET /live/download.json',
			({ res, person }) => {
				developerOnly(person);
				const now = deps.now();
				res.writeHead(200, {
					'content-type': 'application/json; charset=utf-8',
					'content-disposition': `attachment; filename="saha-textile-ca-answers-${DAY.format(now)}.json"`,
				});
				res.end(JSON.stringify(exportAll(store, questions, now), null, '\t'));
			},
		],
		[
			'POST /live/import',
			async ({ req, res, person }) => {
				developerOnly(person);
				const data = flatten(await body(req, transferSchema, IMPORT_LIMIT));
				const unknown = unknownQuestions(data, questions);
				if (unknown.length > 0)
					throw new Refusal(
						404,
						'no_question',
						`${unknown.length} questions in the file are not on the page (${unknown.join(', ')}); nothing was imported.`,
					);
				const problems = importProblems(data);
				if (problems.length > 0)
					throw new Refusal(400, 'invalid', `${problems.join('; ')}; nothing was imported.`);
				const result = store.importAll(data, at());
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
				const file = all();
				const round = file.rounds.find((candidate) => candidate.key === key);
				if (round === undefined)
					throw new Refusal(
						400,
						'invalid',
						`round is one of ${questions.rounds.map((candidate) => candidate.key).join(', ')}.`,
					);
				const code = await deps.word();
				const day = DAY.format(deps.now());
				const form = code.buildWord(questionnaireOf(round, file.questions), {
					title: `Saha Textile: questions for the CA, ${round.title.toLowerCase()} (answers on ${day})`,
					answers: wordAnswers(round, file.questions, store.state().answers),
				});
				res.writeHead(200, {
					'content-type': DOCX,
					'content-disposition': `attachment; filename="saha-textile-ca-answers-${round.key}-${day}.docx"`,
				});
				res.end(form);
			},
		],
	]);
}
