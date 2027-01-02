import { type Faults, type GmailOperation, wait } from './faults.ts';
import { type Answer, formOf, type Incoming, json, objectOf } from './http.ts';
import type { StateStore } from './state.ts';

/**
 * Gmail as the Contact Us round uses it: a mailbox's sign-in, its address and aliases, placing a message in it
 * (`messages.import`) and finding one by its Message-ID. Like Gmail, it places a message each time it is asked, so
 * `state.mail` counts how often the API imported one. Every other Gmail call is answered as unknown.
 *
 * A mailbox needs no setting up: the sign-in code is its address, and its tokens name it, so every API copy and a
 * simulator started again know it. The add-only key (a service account) is believed by what it asks for, not by its
 * signature: the simulator knows no keys.
 */

const MAILBOX = '/gmail/v1/users/me';
const REFRESH = 'refresh:';
const ACCESS = 'access:';
/** What the add-only key's sign-in gives: it may place mail and nothing else. */
const ADD_ONLY = 'add-only:';
const INSERT = 'https://www.googleapis.com/auth/gmail.insert';

const OPERATIONS: Readonly<Record<string, GmailOperation>> = {
	'POST /token': 'token',
	'POST /revoke': 'revoke',
	[`GET ${MAILBOX}/profile`]: 'profile',
	[`GET ${MAILBOX}/settings/sendAs`]: 'sendAs',
	[`POST ${MAILBOX}/messages/import`]: 'importMessage',
	[`GET ${MAILBOX}/messages`]: 'findMessage',
};

/** Whom a service account's signed request acts for, when it asks for the add-only right alone. */
const addOnlyFor = (assertion = ''): string | undefined => {
	const claims = objectOf(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8'));
	return claims?.['iss'] && claims['scope'] === INSERT ? String(claims['sub']) : undefined;
};

/** A header of a raw message, or an empty text. */
const headerOf = (message: string, name: string): string =>
	new RegExp(`^${name}: *(.+)$`, 'im').exec(message)?.[1]?.trim() ?? '';

const bare = (messageId: string): string => messageId.replace(/[<>]/g, '');

const refused = (status: number, message: string): Answer => json(status, { error: { code: status, message } });

export class GmailSimulator {
	readonly #deps: { store: StateStore; faults: Faults };

	constructor(deps: { store: StateStore; faults: Faults }) {
		this.#deps = deps;
	}

	/** The answer to a Gmail or Google token call, or null when it is neither. */
	async handle(request: Incoming): Promise<Answer | null> {
		const operation = OPERATIONS[`${request.method} ${request.path}`];
		if (!operation) return null;
		const fault = this.#deps.faults.take('gmail', operation);
		if (fault) await wait(fault.delayMs);
		if (fault?.status) return refused(fault.status, 'A fault this test asked for');
		const answer = this.#answer(operation, request);
		this.#deps.store.save();
		return fault?.loseAnswer ? refused(502, 'The answer was lost on the way back') : answer;
	}

	#answer(operation: GmailOperation, request: Incoming): Answer {
		if (operation === 'token') return this.#token(request);
		if (operation === 'revoke') return json(200, {});
		const [, addOnly, mailbox] =
			new RegExp(`^Bearer (?:${ACCESS}|(${ADD_ONLY}))(.+)$`).exec(request.headers['authorization'] ?? '') ?? [];
		if (!mailbox) return refused(401, 'Invalid Credentials');
		if (addOnly && operation !== 'importMessage') return refused(403, 'Insufficient Permission');
		if (operation === 'profile') return json(200, { emailAddress: mailbox, historyId: '1' });
		if (operation === 'sendAs') return json(200, { sendAs: [{ sendAsEmail: mailbox, isPrimary: true }] });
		if (operation === 'importMessage') return this.#import(mailbox, request);
		const wanted = /^rfc822msgid:(.+)$/.exec(request.query.get('q') ?? '')?.[1];
		const found = this.#deps.store.state.mail.filter(
			(mail) => mail.mailbox === mailbox && bare(mail.messageId) === wanted,
		);
		return json(200, { messages: found.map(({ id }) => ({ id, threadId: id })) });
	}

	/**
	 * Google's token endpoint: a sign-in code (the mailbox's address), a refresh token or a service account's signed
	 * request becomes an access token.
	 */
	#token(request: Incoming): Answer {
		const form = formOf(request.body);
		if (form['grant_type'] === 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
			const sub = addOnlyFor(form['assertion']);
			if (!sub) return json(401, { error: 'unauthorized_client' });
			return json(200, { access_token: `${ADD_ONLY}${sub}`, expires_in: 3600, token_type: 'Bearer' });
		}
		const mailbox =
			form['grant_type'] === 'authorization_code'
				? form['code']
				: form['refresh_token']?.startsWith(REFRESH) && form['refresh_token'].slice(REFRESH.length);
		if (!mailbox) return json(400, { error: 'invalid_grant' });
		return json(200, {
			access_token: `${ACCESS}${mailbox}`,
			refresh_token: `${REFRESH}${mailbox}`,
			expires_in: 3600,
			token_type: 'Bearer',
		});
	}

	#import(mailbox: string, request: Incoming): Answer {
		const raw = objectOf(request.body)?.['raw'];
		if (typeof raw !== 'string' || !raw) return refused(400, "'raw' RFC822 payload message string is required");
		const message = Buffer.from(raw, 'base64url').toString('utf8');
		const { store } = this.#deps;
		const id = `mail${String(store.next()).padStart(8, '0')}`;
		const messageId = headerOf(message, 'Message-ID');
		store.state.mail.push({ id, mailbox, messageId, at: new Date().toISOString() });
		store.log('gmail', 'importMessage', messageId);
		return json(200, { id, threadId: id });
	}
}
