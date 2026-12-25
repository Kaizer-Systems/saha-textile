import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

import { LoginsStore } from './logins-store.js';
import {
	LOGIN_ID,
	type Login,
	PIN,
	ROLES,
	type Role,
	ROLE_LABELS,
	hashPin,
	loginsSchema,
	normalId,
	packLogins,
	unpackLogins,
} from './logins.js';
import { messageOf } from './settings.js';

/**
 * Who can sign in to the developer portal (`pnpm portal:logins`, through apps/portal-answers/logins.mjs):
 *
 *   pnpm portal:logins add           asks a name, an email, a login ID, a role and a PIN twice (not shown)
 *   pnpm portal:logins pin <id>      a new PIN: ends that person's sessions and opens a locked login
 *   pnpm portal:logins remove <id>   ends their sessions too; the last developer stays
 *   pnpm portal:logins list          names, login IDs, emails and roles; never a PIN or its hash
 *
 * The list lives in Infisical (PORTAL_LOGINS, tools project, /tools). A change is saved there first, then written into
 * this Mac's logins.db, so it holds here at once; the server gets it when the portal is next started there (Deploy
 * tools). A PIN is turned into its hash here, before anything is saved, and is never printed or kept.
 */

export type Ask = (question: string, hidden?: boolean) => Promise<string>;

export interface LoginsDeps {
	log: (line: string) => void;
	ask: Ask;
	/** The list in Infisical on its one line, or undefined when it holds none yet. */
	read: () => string | undefined;
	/** Saves the list's one line in Infisical, or throws saying why not. */
	save: (line: string) => void;
	/** The folder of this Mac's logins.db. */
	dataDir: string;
}

export const USAGE = 'Usage: pnpm portal:logins [add | pin <login ID> | remove <login ID> | list]';

/** What stops a command, said to the person as it is. */
class Stop extends Error {}

/** The folder `pnpm portal:answers` and the Mac's portal use. */
export const macDataDir = (env: Record<string, string | undefined>, home: string = homedir()): string =>
	env['PORTAL_ANSWERS_DATA_DIR'] || join(home, 'Library', 'Application Support', 'Portal Answers');

async function askPin(ask: Ask): Promise<string> {
	const pin = await ask('PIN, 6 digits', true);
	if (!PIN.test(pin)) throw new Stop('Not saved: a PIN is exactly 6 digits.');
	if ((await ask('Again', true)) !== pin) throw new Stop('Not saved: the two PINs differ.');
	return hashPin(pin);
}

async function askLogin(ask: Ask): Promise<Login> {
	const name = (await ask('Name')).trim();
	const email = normalId(await ask('Email'));
	const id = normalId(await ask('Login ID'));
	if (!LOGIN_ID.test(id))
		throw new Stop('Not saved: a login ID is 2 to 32 letters, digits, dots, dashes or underscores, or an email.');
	const typed = normalId(await ask('Role: developer, owner or ca (Enter for developer)')) || 'developer';
	const role = ROLES.find((known) => known === typed);
	if (role === undefined) throw new Stop('Not saved: the role is developer, owner or ca.');
	return { id, email, name, role, pin: await askPin(ask) };
}

const who = (role: Role) => (role === 'developer' ? 'the whole portal' : `the questions page, as ${ROLE_LABELS[role]}`);

/** Runs one command; answers the exit code. */
export async function loginsMain(args: string[], deps: LoginsDeps): Promise<number> {
	const [command, typed] = args;
	const named = command === 'pin' || command === 'remove';
	if (!(named ? args.length === 2 : args.length === 1 && (command === 'add' || command === 'list'))) {
		deps.log(USAGE);
		return 1;
	}
	try {
		const line = deps.read();
		const list = line === undefined ? [] : unpackLogins(line);
		if (command === 'list') {
			for (const { id, name, email, role } of list) deps.log(`${id}  ·  ${name}  ·  ${email}  ·  ${who(role)}`);
			if (list.length === 0) deps.log('Nobody can sign in yet. Add the first login: pnpm portal:logins add');
			return 0;
		}
		const login = named ? list.find((known) => known.id === normalId(`${typed}`)) : await askLogin(deps.ask);
		if (login === undefined) throw new Stop(`Not saved: no login has the ID ${typed}.`);
		const others = list.filter((known) => known.id !== login.id);
		if (command === 'add' && others.length !== list.length)
			throw new Stop(
				`Not saved: ${login.id} is there already. Change its PIN with: pnpm portal:logins pin ${login.id}`,
			);
		const changed = command === 'pin' ? { ...login, pin: await askPin(deps.ask) } : login;
		const next = loginsSchema.safeParse(command === 'remove' ? others : [...others, changed]);
		if (!next.success) throw new Stop(`Not saved: ${next.error.issues.map((issue) => issue.message).join('; ')}.`);
		deps.save(packLogins(next.data));
		const store = LoginsStore.open(deps.dataDir);
		store.match(next.data);
		store.close();
		deps.log(
			command === 'remove'
				? `Removed. ${login.id} can no longer sign in on this Mac.`
				: `Saved. ${login.id} can sign in on this Mac now (${who(login.role)}).`,
		);
		deps.log('The server gets the change when you start the portal there (Deploy tools).');
		return 0;
	} catch (error) {
		deps.log(messageOf(error));
		return 1;
	}
}

/**
 * Asks on a terminal, one line an answer, and shows nothing of a hidden one. Answers piped in are read the same way, so
 * a PIN never has to be on a command line.
 */
export function asker(
	input: NodeJS.ReadableStream,
	output: NodeJS.WritableStream,
	terminal: boolean,
): { ask: Ask; close: () => void } {
	let hidden = false;
	const shown = new Writable({
		write(chunk: Buffer, _encoding, done) {
			if (!hidden) output.write(chunk);
			done();
		},
	});
	const lines = createInterface({ input, output: shown, terminal });
	const answers = lines[Symbol.asyncIterator]();
	return {
		ask: async (question, hide = false) => {
			output.write(`${question}: `);
			hidden = hide;
			const answer = await answers.next();
			hidden = false;
			if (hide) output.write('\n');
			if (answer.done === true) throw new Stop('Not saved: the answers ended early.');
			return answer.value;
		},
		close: () => lines.close(),
	};
}
