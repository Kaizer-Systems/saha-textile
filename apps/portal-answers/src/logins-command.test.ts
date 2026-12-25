import { homedir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LOGINS, PIN, tempFolder } from '../test/kit.js';
import { type LoginsDeps, USAGE, asker, loginsMain, macDataDir } from './logins-command.js';
import { LoginsStore } from './logins-store.js';
import { packLogins, pinMatches, unpackLogins } from './logins.js';

let folder: ReturnType<typeof tempFolder>;
beforeEach(() => {
	folder = tempFolder();
});
afterEach(() => {
	folder.remove();
});

/** The command with typed `answers`; `saved` is what Infisical holds. */
function mac(answers: string[] = [], saved: string | undefined = packLogins(LOGINS), over: Partial<LoginsDeps> = {}) {
	const said: string[] = [];
	const hidden: string[] = [];
	const vault: { saved: string | undefined } = { saved };
	const deps: LoginsDeps = {
		log: (line) => said.push(line),
		ask: async (question, hide) => {
			if (hide === true) hidden.push(question);
			return answers.shift() ?? '';
		},
		read: () => vault.saved,
		save: (line) => {
			vault.saved = line;
		},
		dataDir: folder.dir,
		...over,
	};
	return { said, hidden, vault, run: (...args: string[]) => loginsMain(args, deps) };
}

/** This Mac's own list. */
function here() {
	const store = LoginsStore.open(folder.dir);
	const list = store.all();
	store.close();
	return list;
}

describe('pnpm portal:logins', () => {
	it('adds the first login: its PIN hashed, in Infisical and on this Mac', async () => {
		const first = mac([' Asha Roy ', 'Asha@Example.test', 'Super Admin', '', PIN, PIN], undefined);
		first.vault.saved = undefined;
		expect(await first.run('add')).toBe(0);
		expect(first.hidden).toEqual(['PIN, 6 digits', 'Again']);
		const [login] = unpackLogins(`${first.vault.saved}`);
		expect(login).toMatchObject({
			id: 'superadmin',
			email: 'asha@example.test',
			name: 'Asha Roy',
			role: 'developer',
		});
		expect(pinMatches(PIN, `${login?.pin}`)).toBe(true);
		expect(here()).toEqual([login]);
		expect(first.said).toEqual([
			'Saved. superadmin can sign in on this Mac now (the whole portal).',
			'The server gets the change when you start the portal there (Deploy tools).',
		]);
		expect(JSON.stringify(first.said)).not.toMatch(/argon2|204816/);
	});

	it('adds an owner or a CA for the questions page', async () => {
		const added = mac(['New CA', 'new@example.test', 'new@example.test', 'CA', PIN, PIN]);
		expect(await added.run('add')).toBe(0);
		expect(added.said[0]).toBe(
			'Saved. new@example.test can sign in on this Mac now (the questions page, as the CA).',
		);
		expect(here()).toHaveLength(4);
	});

	it('saves nothing when an answer is not right', async () => {
		const refuse = async (answers: string[], ...args: string[]) => {
			const tried = mac(answers);
			const before = tried.vault.saved;
			expect(await tried.run(...args)).toBe(1);
			expect(tried.vault.saved).toBe(before);
			return tried.said.join('\n');
		};
		expect(await refuse(['A', 'a@x.test', '!'], 'add')).toMatch(/a login ID is 2 to 32/);
		expect(await refuse(['A', 'a@x.test', 'aa', 'boss'], 'add')).toMatch(/the role is developer, owner or ca/);
		expect(await refuse(['A', 'a@x.test', 'aa', '', '12345'], 'add')).toMatch(/exactly 6 digits/);
		expect(await refuse(['A', 'a@x.test', 'aa', '', PIN, '204817'], 'add')).toMatch(/the two PINs differ/);
		expect(await refuse(['A', 'a@x.test', 'dev', '', PIN, PIN], 'add')).toMatch(/dev is there already/);
		expect(await refuse(['A', 'dev@example.test', 'aa', '', PIN, PIN], 'add')).toMatch(
			/share a login ID or an email/,
		);
		expect(await refuse([], 'pin', 'nobody')).toMatch(/no login has the ID nobody/);
		expect(await refuse([], 'remove', 'dev')).toMatch(/one login at least is a developer/);
	});

	it('changes a PIN and removes a login', async () => {
		const changed = mac(['975310', '975310']);
		expect(await changed.run('pin', 'DEV')).toBe(0);
		expect(pinMatches('975310', `${here().find(({ id }) => id === 'dev')?.pin}`)).toBe(true);
		const removed = mac([], changed.vault.saved);
		expect(await removed.run('remove', 'ca@example.test')).toBe(0);
		expect(removed.said[0]).toBe('Removed. ca@example.test can no longer sign in on this Mac.');
		expect(here().map(({ id }) => id)).toEqual(['dev', 'owner@example.test']);
	});

	it('lists who can sign in, never a PIN or its hash', async () => {
		const listed = mac();
		expect(await listed.run('list')).toBe(0);
		expect(listed.said[1]).toBe(
			'owner@example.test  ·  Owner Person  ·  owner@example.test  ·  the questions page, as the owner',
		);
		expect(listed.said.join()).not.toMatch(/argon2/);
		const empty = mac();
		empty.vault.saved = undefined;
		expect(await empty.run('list')).toBe(0);
		expect(empty.said[0]).toMatch(/Nobody can sign in yet/);
	});

	it('says how it is used, and why Infisical could not be read or written', async () => {
		for (const args of [[], ['ad'], ['add', 'x'], ['pin'], ['list', 'x']]) {
			const tried = mac();
			expect(await tried.run(...args)).toBe(1);
			expect(tried.said).toEqual([USAGE]);
		}
		const offline = mac([PIN, PIN], undefined, {
			save: () => {
				throw new Error('Not saved: Infisical refused the save (exit 1).');
			},
		});
		expect(await offline.run('pin', 'dev')).toBe(1);
		expect(offline.said).toEqual(['Not saved: Infisical refused the save (exit 1).']);
		expect(here()).toEqual([]);
	});

	it('keeps the list where the Mac’s portal looks for it', () => {
		expect(macDataDir({ PORTAL_ANSWERS_DATA_DIR: '/scratch' })).toBe('/scratch');
		expect(macDataDir({})).toBe(join(homedir(), 'Library', 'Application Support', 'Portal Answers'));
	});
});

describe('asking on the terminal', () => {
	it('reads one line an answer, echoes what is typed, and never a hidden one', async () => {
		for (const terminal of [true, false]) {
			const input = new PassThrough();
			const output = new PassThrough();
			let seen = '';
			output.on('data', (chunk: Buffer) => (seen += chunk.toString('utf8')));
			const { ask, close } = asker(input, output, terminal);
			input.write('Asha\r\n');
			expect(await ask('Name')).toBe('Asha');
			const pin = ask('PIN, 6 digits', true);
			input.write('204816\r\n');
			expect(await pin).toBe('204816');
			expect(seen).toContain('Name: ');
			expect(seen).toContain('PIN, 6 digits: ');
			expect(seen).not.toContain('204816');
			const ended = ask('Again', true);
			input.end();
			await expect(ended).rejects.toThrow(/ended early/);
			close();
		}
	});
});
