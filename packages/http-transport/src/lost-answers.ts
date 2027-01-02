/**
 * What a call that got no answer means to the person who made it, for both apps.
 *
 * The browser's own words for it ("Failed to fetch") are for a log. What the person needs to know is whether to press
 * the button again, and that depends on the call: a form that carries a once-only key adds nothing twice, a change of a
 * record keeps what was typed, a button may already have sent its message. So each app's interceptor asks this class
 * about every failed call and puts the answer beside the error, as a code of ours. The error itself stays as it came: its
 * status is still 0, which the code that waits for the connection, asks again or keeps the bag offline looks at.
 *
 * It also remembers which saves got no answer. When such a save is pressed again and refused because the record has
 * changed since, the one who changed it may be the same person, so the page can't say "someone else saved this first".
 */

/** What the page says, by the same word key in both apps. */
export type LostCode =
	/** The form has a once-only key: pressed again, it adds nothing twice. */
	| 'no_answer_once'
	/** What was typed is still in the form. */
	| 'no_answer_save'
	/** Nothing was typed: a list, a page, a button by itself. */
	| 'no_answer_again'
	/** The button sends a message, which may have gone. */
	| 'no_answer_sent'
	/** Refused now because the record has changed since it was read, after an earlier press that got no answer. */
	| 'changed_after_no_answer';

/** The API's routes that write, by what pressing again does; any other one writes over a record. Each as `POST /a/:id`. */
export interface CallRoutes {
	/** Marked `@AddsOnce`: the form's key adds it once. */
	readonly once: readonly string[];
	/** They keep nothing that was typed: a question, a sign-in, an upload, a box that saves by itself and goes back. */
	readonly again: readonly string[];
	/** Pressed again they send a second message. */
	readonly sends: readonly string[];
}

/** One call, as its page made it. */
export interface MadeCall {
	readonly method: string;
	/** The whole address. */
	readonly url: string;
	/** What it sent. */
	readonly body: unknown;
}

/** The parts of a failed call this reads; Angular's `HttpErrorResponse` has them. */
export interface FailedCall {
	readonly status: number;
	readonly error: unknown;
	/** Put here by the app's interceptor (`LostAnswers.failed`). */
	lostCode?: LostCode;
}

/** The window, as far as this needs it. */
export interface LeavingWindow {
	addEventListener(event: 'pagehide' | 'pageshow', listener: () => void): void;
}

/** What a proxy answers when our API doesn't: a gateway's own statuses, and those of the network in front of it. */
const isGateway = (status: number): boolean => (status >= 502 && status <= 504) || (status >= 520 && status <= 530);

/** The fields a form names its copy with: the record as it was read (`docs/backend/adds-once.md`). */
const COPY = /^(?:revision|version|asRead|expected[A-Z]\w*)$/;
/** What a form sends of itself besides: nobody typed it. */
const OWN = /^(?:requestKey|locale)$/;

/** A refusal because the record is not the one the form was made from. */
const OLDER_COPY = /^stale_|_changed$/;

/** The code beside a failed call; null when it got an answer, or none of our interceptors saw it. */
export function lostCodeOf(error: unknown): LostCode | null {
	return (error as Partial<FailedCall> | null | undefined)?.lostCode ?? null;
}

/** The payload of our API's own envelope, as far as this reads it. */
function ourPayload(body: unknown): { issues?: unknown } | null {
	const payload = (body as { error?: unknown } | null | undefined)?.error;
	if (typeof payload !== 'object' || payload === null) return null;
	const { code, issues } = payload as { code?: unknown; issues?: unknown };
	return typeof code === 'string' || Array.isArray(issues) ? { issues } : null;
}

/** Ended by the page itself: a Stop, or a search typed over. Nobody waits for its answer. */
const wasEnded = (body: unknown): boolean => (body as { name?: unknown } | null | undefined)?.name === 'AbortError';

/** Whether nothing of ours answered: no connection, a time-out, or a gateway that says our API isn't there. */
export function gotNoAnswer({ status, error }: Pick<FailedCall, 'status' | 'error'>): boolean {
	if (wasEnded(error)) return false;
	return status === 0 || (isGateway(status) && ourPayload(error) === null);
}

/** Nothing, or only on or off. */
const isSwitch = (value: unknown): boolean => value === undefined || value === null || typeof value === 'boolean';

/** Whether what was sent holds something a person typed or picked. A switch by itself goes back, and is pressed again. */
function holdsTyped(body: unknown): boolean {
	if (typeof body !== 'object' || body === null) return body !== undefined && body !== null && body !== '';
	const fields = Object.entries(body);
	// A file, or a form with one, shows no fields of its own.
	if (!fields.length) return Object.getPrototypeOf(body) !== Object.prototype && !Array.isArray(body);
	return fields.some(([name, value]) => !COPY.test(name) && !OWN.test(name) && !isSwitch(value));
}

/** Whether what was sent names the copy it was made from. Only such a save is refused for an older copy. */
const namesItsCopy = (body: unknown): boolean => Object.keys(Object(body)).some((name) => COPY.test(name));

/** A trial run: it says what a save would do, and changes nothing. */
const isTrial = (body: unknown): boolean => (body as { dryRun?: unknown } | null | undefined)?.dryRun === true;

/** `/admin/orders/ord_1` against `/admin/orders/:id`. */
function fits(pattern: readonly string[], path: readonly string[]): boolean {
	return pattern.length === path.length && pattern.every((part, at) => part.startsWith(':') || part === path[at]);
}

/** One of an older copy, unless the refusal names another person who saved first. */
function isOlderCopy({ status, error }: Pick<FailedCall, 'status' | 'error'>): boolean {
	const issues = ourPayload(error)?.issues;
	const issue = (Array.isArray(issues) ? issues[0] : null) as {
		code?: unknown;
		message?: unknown;
		params?: { changedBy?: unknown; changedByYou?: unknown };
	} | null;
	if (status !== 409 || !issue) return false;
	if (issue.params?.changedBy && issue.params.changedByYou !== 1) return false;
	return [issue.code, issue.message].some((text) => typeof text === 'string' && OLDER_COPY.test(text));
}

/** The calls of one tab that got no answer. */
export class LostAnswers {
	private readonly routes: Readonly<Record<keyof CallRoutes, readonly (readonly string[])[]>>;
	/** The saves over a copy that got no answer, by address alone: never what was typed. */
	private readonly unanswered = new Set<string>();
	private leaving = false;

	/** `api`: where our API is, now. `view`: the browser's window; null on a server. */
	constructor(
		routes: CallRoutes,
		private readonly api: () => string,
		view: LeavingWindow | null = null,
	) {
		const parts = (list: readonly string[]) => list.map((route) => route.split('/'));
		this.routes = { once: parts(routes.once), again: parts(routes.again), sends: parts(routes.sends) };
		view?.addEventListener('pagehide', () => (this.leaving = true));
		view?.addEventListener('pageshow', () => (this.leaving = false));
	}

	/** The person is leaving the site, which ends the calls under way: nothing is said about them. */
	get isLeaving(): boolean {
		return this.leaving;
	}

	/** The API answered "done". */
	answered(call: MadeCall): void {
		this.unanswered.delete(this.nameOf(call));
	}

	/** The person went to another page: its forms read their records anew. */
	pageChanged(): void {
		this.unanswered.clear();
	}

	/** What a failed call is called beside its error; null for a refusal, which has words of its own. */
	failed(call: MadeCall, failure: Pick<FailedCall, 'status' | 'error'>): LostCode | null {
		const name = this.nameOf(call);
		if (gotNoAnswer(failure)) {
			if (this.leaving) return null;
			if (namesItsCopy(call.body)) this.unanswered.add(name);
			return this.codeFor(call);
		}
		// An ended call was no answer either: what is known about the address stands.
		if (wasEnded(failure.error) || !this.unanswered.delete(name)) return null;
		return isOlderCopy(failure) ? 'changed_after_no_answer' : null;
	}

	private codeFor(call: MadeCall): LostCode {
		const path = this.pathOf(call);
		if (path === null || call.method === 'GET' || isTrial(call.body)) return 'no_answer_again';
		const made = `${call.method} ${path}`.split('/');
		const is = (kind: keyof CallRoutes) => this.routes[kind].some((route) => fits(route, made));
		if (is('sends')) return 'no_answer_sent';
		if (is('once')) return 'no_answer_once';
		return is('again') || !holdsTyped(call.body) ? 'no_answer_again' : 'no_answer_save';
	}

	/** The address inside our API, without its question mark and what follows; null for an address elsewhere. */
	private pathOf({ url }: MadeCall): string | null {
		const base = this.api().replace(/\/+$/, '');
		return url.startsWith(`${base}/`) ? String(url.slice(base.length).split(/[?#]/)[0]) : null;
	}

	private nameOf(call: MadeCall): string {
		return `${call.method} ${String(call.url.split(/[?#]/)[0])}`;
	}
}
