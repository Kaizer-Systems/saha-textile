/**
 * Talks to the portal's own program (apps/portal-service) under /live/: same origin, so the portal's session goes with
 * every request and no token is handled here. When that session has ended, the page turns to the sign-in. Every write carries `x-portal-answers: 1`, which a page
 * on another site cannot send without the program's own permission.
 */
import { openSignIn } from '../PortalSession/lockDeveloperPortal';
import type { Answer, Box, Draft, Role, Status } from './logic';

export interface State {
	seq: number;
	answers: Record<string, Answer>;
	history: Record<string, number>;
	comments: Record<string, { total: number; open: number }>;
	here: Role[];
	rewritten: string[];
	/** The follow-up boxes, in page order. */
	boxes: Box[];
}
export interface Me {
	role: Role;
	label: string;
	/** The login ID; empty on the dev server, which has no sign-in. */
	who: string;
}
export interface HistoryEntry {
	rev: number;
	action: 'save' | 'undo' | 'import' | 'import-cleared' | 'rewritten';
	by: Role;
	who: string;
	at: string;
	ticked: string[];
	note: string;
	status: Status | null;
	statusNote: string;
	cells: Record<string, string>;
	reason: string | null;
}
export interface Comment {
	id: number;
	replyTo: number | null;
	text: string;
	by: Role;
	who: string;
	at: string;
	resolved: { by: Role; who: string; at: string } | null;
}
export type LiveEvent =
	| { type: 'answer'; seq: number; answer: Answer }
	| { type: 'comment'; seq: number; qkey: string; counts: { total: number; open: number } }
	| { type: 'here'; here: Role[] };

/** A save refused because someone saved first (`current` is theirs), or because the question changed meanwhile. */
export class Refused extends Error {
	readonly code: 'conflict' | 'reworded';
	readonly current: Answer | null;
	constructor(code: 'conflict' | 'reworded', current: Answer | null) {
		super(code);
		this.code = code;
		this.current = current;
	}
}

export function client(base: string) {
	const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
		const response = await fetch(`${base}${path}`, {
			credentials: 'same-origin',
			...init,
			headers: { 'x-portal-answers': '1', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
		});
		const body: unknown = await response.json().catch(() => null);
		if (response.status === 409 && body && typeof body === 'object') {
			const refused = body as { error?: string; current?: Answer };
			throw new Refused(refused.error === 'reworded' ? 'reworded' : 'conflict', refused.current ?? null);
		}
		if (response.status === 401 && base.startsWith('/')) openSignIn();
		if (!response.ok) throw new Error(`portal service: ${response.status}`);
		return body as T;
	};
	const post = <T>(path: string, payload: unknown) =>
		call<T>(path, { method: 'POST', body: JSON.stringify(payload) });
	return {
		me: () => call<Me>('/me'),
		state: () => call<State>('/state'),
		save: (qkey: string, baseRev: number | null, qhash: string, draft: Draft) =>
			post<{ answer: Answer }>('/answers', { qkey, baseRev, qhash, ...draft }).then((result) => result.answer),
		undo: (qkey: string, rev: number) =>
			post<{ answer: Answer }>('/answers/undo', { qkey, rev }).then((result) => result.answer),
		history: (qkey: string) => call<HistoryEntry[]>(`/history?qkey=${encodeURIComponent(qkey)}`),
		comments: (qkey: string) => call<Comment[]>(`/comments?qkey=${encodeURIComponent(qkey)}`),
		comment: (qkey: string, text: string, replyTo: number | null) =>
			post<{ comment: Comment }>('/comments', { qkey, text, ...(replyTo ? { replyTo } : {}) }).then(
				(result) => result.comment,
			),
		resolve: (id: number) =>
			post<{ comment: Comment }>('/comments/resolve', { id }).then((result) => result.comment),
		/** Server-sent events; returns a function that closes the stream. `onOpen` runs on every (re)connect. */
		events: (onEvent: (event: LiveEvent) => void, onOpen: () => void, onDown: () => void) => {
			const source = new EventSource(`${base}/events`);
			const read = (type: LiveEvent['type']) => (message: MessageEvent<string>) => {
				try {
					onEvent({ type, ...(JSON.parse(message.data) as object) } as LiveEvent);
				} catch {
					// A malformed line is skipped; the next state fetch puts things right.
				}
			};
			source.addEventListener('answer', read('answer'));
			source.addEventListener('comment', read('comment'));
			source.addEventListener('here', read('here'));
			source.addEventListener('open', onOpen);
			source.addEventListener('error', onDown);
			return () => source.close();
		},
		downloadUrl: (what: 'docx' | 'json', round: string) =>
			what === 'docx' ? `${base}/download.docx?round=${encodeURIComponent(round)}` : `${base}/download.json`,
	};
}
export type Client = ReturnType<typeof client>;
