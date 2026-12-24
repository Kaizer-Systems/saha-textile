import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	scalerCopiesSchema,
	scalerResultSchema,
	scalerSelfSchema,
} from '@saha-textile/release-console-contracts/scaler';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * The scaler's host helper (docker/production/bin/scaler-host.sh) with stand-ins: Docker answers from a file of
 * containers, receive-release.sh records what it was given and answers as told, the cgroup tree is a folder.
 */
const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docker/production/bin/scaler-host.sh');
const FULL_ID = 'a'.repeat(64);

const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const containers = JSON.parse(fs.readFileSync(path.join(process.env.STAND_IN, 'containers.json'), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'ps') console.log(containers.map((c) => c.Id).join('\\n'));
if (args[0] === 'inspect') for (const id of args.slice(3)) console.log(JSON.stringify(containers.find((c) => c.Id === id)));
`;

const RECEIVE = `#!/usr/bin/env bash
input="$(cat)"
if [[ "$input" == address ]]; then
	echo asked >>"$STAND_IN/asked"
	[[ -f "$STAND_IN/public" ]] || { echo 'FAILED: This server does not know its public address.' >&2; exit 1; }
	cat "$STAND_IN/public"
	exit 0
fi
printf '%s\\n' "$input" > "$STAND_IN/received.txt"
case "$(cat "$STAND_IN/answer")" in
done) echo 'Scaled'; echo 'shop runs 3 copies.' ;;
refused) echo 'FAILED: A deploy, a move, a restart or another scale is changing this server.' >&2; exit 1 ;;
*) exit 3 ;;
esac
`;

let root = '';
let standIn = '';
let cgroup = '';

const container = (id: string, service: string | null, number: string, extra: Record<string, unknown> = {}) => ({
	Id: id,
	Name: `/saha-textile-${service}-${number}`,
	Config: {
		Labels: service ? { 'com.docker.compose.service': service, 'com.docker.compose.container-number': number } : {},
	},
	NetworkSettings: { Networks: { 'saha-textile_private': { IPAddress: '172.30.0.7' } } },
	State: { StartedAt: '2026-12-16T05:00:00Z', Health: { Status: 'healthy' } },
	...extra,
});

/** Another change on the server: a process that holds its lock as the scripts take it (bin/lib.sh), until killed. */
async function holdServer(serverRoot: string): Promise<{ kill(): Promise<void> }> {
	const child = spawn(
		'bash',
		[
			'-c',
			'source "$1" && hold_server 0 && echo held && exec cat >/dev/null',
			'hold',
			join(dirname(SCRIPT), 'lib.sh'),
		],
		{
			env: { ...process.env, SAHA_TEXTILE_ROOT: serverRoot },
			stdio: ['pipe', 'pipe', 'inherit'],
		},
	);
	await once(child.stdout, 'data');
	return {
		async kill() {
			child.kill('SIGKILL');
			await once(child, 'exit');
		},
	};
}

/** One pass of the helper; its Python and stand-ins take seconds on a busy machine, so each describe allows a minute. */
const run = () =>
	spawnSync('bash', [SCRIPT, '--once'], {
		encoding: 'utf8',
		env: {
			...process.env,
			PATH: `${standIn}:${process.env.PATH ?? ''}`,
			STAND_IN: standIn,
			SAHA_TEXTILE_ROOT: root,
			RECEIVE_RELEASE: join(standIn, 'receive-release.sh'),
			CGROUP_ROOT: cgroup,
		},
	});

const request = (id: string, body: unknown) =>
	writeFileSync(
		join(root, 'scaler', 'requests', `${id}.json`),
		typeof body === 'string' ? body : JSON.stringify(body),
	);
const resultOf = (id: string) =>
	scalerResultSchema.parse(JSON.parse(readFileSync(join(root, 'scaler', 'host', 'results', `${id}.json`), 'utf8')));
const copies = () =>
	scalerCopiesSchema.parse(JSON.parse(readFileSync(join(root, 'scaler', 'host', 'copies.json'), 'utf8')));
const self = () => scalerSelfSchema.parse(JSON.parse(readFileSync(join(root, 'scaler', 'host', 'self.json'), 'utf8')));
/** The live release's layout/server.env. */
const layout = (text: string) => {
	mkdirSync(join(root, 'current', 'layout'), { recursive: true });
	writeFileSync(join(root, 'current', 'layout', 'server.env'), text);
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'saha-textile-scaler-host-'));
	standIn = join(root, 'stand-in');
	cgroup = join(root, 'cgroup');
	mkdirSync(join(root, 'scaler', 'requests'), { recursive: true });
	mkdirSync(standIn, { recursive: true });
	mkdirSync(join(cgroup, 'system.slice', `docker-${FULL_ID}.scope`), { recursive: true });
	writeFileSync(join(standIn, 'docker'), DOCKER);
	writeFileSync(join(standIn, 'receive-release.sh'), RECEIVE);
	chmodSync(join(standIn, 'docker'), 0o755);
	writeFileSync(join(standIn, 'answer'), 'done');
	writeFileSync(
		join(standIn, 'containers.json'),
		JSON.stringify([
			container(FULL_ID, 'storefront', '2'),
			container('b'.repeat(64), 'api', '1', { NetworkSettings: {}, State: { StartedAt: 't' } }),
			container('c'.repeat(64), null, '1'),
			container('d'.repeat(64), 'api', 'x'),
		]),
	);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('scaler-host.sh: the copies', { timeout: 60_000 }, () => {
	it('lists the stack’s copies with their private address, cgroup and health', () => {
		expect(run().status).toBe(0);
		expect(copies()).toMatchObject({
			busy: false,
			copies: [
				{
					service: 'api',
					number: 1,
					name: 'saha-textile-api-1',
					id: 'bbbbbbbbbbbb',
					address: null,
					cgroup: null,
					health: 'none',
				},
				{
					service: 'storefront',
					number: 2,
					name: 'saha-textile-storefront-2',
					id: 'aaaaaaaaaaaa',
					address: '172.30.0.7',
					cgroup: `system.slice/docker-${FULL_ID}.scope`,
					health: 'healthy',
				},
			],
		});
	});

	it('says the server is busy while its lock is held, a release is being deployed or a restore has not finished', async () => {
		const holder = await holdServer(root);
		run();
		expect(copies().busy).toBe(true);
		// Killed, the run that held it leaves its number in the file and nothing that has to be cleared.
		await holder.kill();
		expect(readFileSync(join(root, 'change.flock'), 'utf8')).not.toBe('');
		run();
		expect(copies().busy).toBe(false);
		for (const mark of ['deploying', 'restoring']) {
			writeFileSync(join(root, mark), '20261216-120000-0123abcd\n');
			run();
			expect(copies().busy).toBe(true);
			rmSync(join(root, mark));
		}
	});

	it('writes an empty list when Docker has nothing', () => {
		writeFileSync(join(standIn, 'containers.json'), '[]');
		run();
		expect(copies().copies).toEqual([]);
	});
});

describe('scaler-host.sh: the server, for the watchers', { timeout: 60_000 }, () => {
	it('describes a server of several: its name, private and public addresses, and public parts', () => {
		layout('LAYOUT_SERVER=web-2\nLAYOUT_PARTS=shop mongo api\nPRIVATE_IP=10.10.0.2\n');
		writeFileSync(join(standIn, 'public'), '203.0.113.2\n');
		expect(run().status).toBe(0);
		expect(self()).toEqual({
			server: 'web-2',
			privateAddress: '10.10.0.2',
			publicAddress: '203.0.113.2',
			parts: ['shop', 'api'],
		});
		expect(existsSync(join(standIn, 'received.txt'))).toBe(false);
	});

	it('names no server on a one-server layout, and asks for no address', () => {
		run();
		expect(self()).toEqual({ server: null, privateAddress: null, publicAddress: null, parts: [] });
		layout('PRIVATE_IP=10.10.0.2\n');
		run();
		expect(self().server).toBeNull();
		expect(existsSync(join(standIn, 'asked'))).toBe(false);
	});

	it('leaves out what it cannot vouch for', () => {
		layout('LAYOUT_SERVER=web-2\nLAYOUT_PARTS=worker\nPRIVATE_IP=10.10.0.300\nnot a line\n');
		run();
		expect(self()).toEqual({ server: 'web-2', privateAddress: null, publicAddress: null, parts: [] });
		expect(readFileSync(join(standIn, 'asked'), 'utf8')).toBe('asked\n');
		layout('LAYOUT_SERVER=Web 2\n');
		run();
		expect(self().server).toBeNull();
	});
});

describe('scaler-host.sh: the requests', { timeout: 60_000 }, () => {
	it('carries a scale through receive-release.sh as the scaler, and writes its outcome', () => {
		request('0000000001aaaa', {
			id: '0000000001aaaa',
			at: 't',
			word: 'scale',
			part: 'shop',
			copies: 3,
			why: 'p95 over its line',
		});
		expect(run().stdout).toContain('scaler request 0000000001aaaa: scale shop 3 -> exit 0');
		expect(readFileSync(join(standIn, 'received.txt'), 'utf8')).toBe('scale shop 3\nscaler\np95 over its line\n');
		expect(resultOf('0000000001aaaa')).toMatchObject({ outcome: 'done', detail: 'shop runs 3 copies.' });
		expect(existsSync(join(root, 'scaler', 'requests', '0000000001aaaa.json'))).toBe(false);
	});

	it('carries a traffic change, and tells a refusal from a failure', () => {
		writeFileSync(join(standIn, 'answer'), 'refused');
		request('0000000002aaaa', {
			id: '0000000002aaaa',
			at: 't',
			word: 'traffic',
			copy: 'saha-textile-api-2',
			direction: 'out',
			why: '3 failed checks',
		});
		run();
		expect(readFileSync(join(standIn, 'received.txt'), 'utf8')).toBe(
			'traffic saha-textile-api-2 out\nscaler\n3 failed checks\n',
		);
		expect(resultOf('0000000002aaaa')).toMatchObject({
			outcome: 'refused',
			detail: 'A deploy, a move, a restart or another scale is changing this server.',
		});
		writeFileSync(join(standIn, 'answer'), 'broken');
		request('0000000003aaaa', {
			id: '0000000003aaaa',
			at: 't',
			word: 'traffic',
			copy: 'saha-textile-api-2',
			direction: 'in',
			why: '2 passing checks',
		});
		run();
		expect(resultOf('0000000003aaaa')).toMatchObject({ outcome: 'failed', detail: 'exit 3' });
	});

	it('carries a rotation with the server’s public address and parts on their own lines', () => {
		request('0000000004aaaa', {
			id: '0000000004aaaa',
			at: 't',
			word: 'rotation',
			server: 'web-2',
			direction: 'out',
			address: '203.0.113.2',
			parts: ['shop', 'api'],
			why: '2 watchers saw it unwell for 30 s',
		});
		expect(run().stdout).toContain('scaler request 0000000004aaaa: rotation web-2 out -> exit 0');
		expect(readFileSync(join(standIn, 'received.txt'), 'utf8')).toBe(
			'rotation web-2 out\nscaler\n2 watchers saw it unwell for 30 s\n203.0.113.2\nshop api\n',
		);
		expect(resultOf('0000000004aaaa').outcome).toBe('done');
	});

	it('refuses anything that is not one of its three words, and runs nothing for it', () => {
		const base = { at: 't', why: 'a good reason' };
		const cases: Array<[string, unknown, string]> = [
			['0000000010aaaa', '{"word":', 'the request is not JSON'],
			[
				'0000000011aaaa',
				{ ...base, id: 'someone-else', word: 'scale', part: 'shop', copies: 2 },
				'the request names another id',
			],
			[
				'0000000012aaaa',
				{ ...base, id: '0000000012aaaa', why: 'no', word: 'scale', part: 'shop', copies: 2 },
				'why is one line of 3 to 200 characters',
			],
			[
				'0000000013aaaa',
				{ ...base, id: '0000000013aaaa', why: 'two\nlines', word: 'scale', part: 'shop', copies: 2 },
				'why is one line',
			],
			[
				'0000000014aaaa',
				{ ...base, id: '0000000014aaaa', word: 'scale', part: 'mongo', copies: 2 },
				'a scale names shop',
			],
			[
				'0000000015aaaa',
				{ ...base, id: '0000000015aaaa', word: 'scale', part: 'shop', copies: true },
				'a scale names shop',
			],
			[
				'0000000016aaaa',
				{ ...base, id: '0000000016aaaa', word: 'traffic', copy: '../etc', direction: 'out' },
				'a traffic change names one copy',
			],
			[
				'0000000017aaaa',
				{ ...base, id: '0000000017aaaa', word: 'restart', part: 'shop' },
				'only scale, traffic and rotation are carried',
			],
			...(
				[
					['0000000021aaaa', { server: 'Web-2' }],
					['0000000022aaaa', { server: 'w'.repeat(41) }],
					['0000000023aaaa', { direction: 'sideways' }],
					['0000000024aaaa', { address: '203.0.113.256' }],
					['0000000025aaaa', { address: 7 }],
					['0000000026aaaa', { parts: [] }],
					['0000000027aaaa', { parts: ['shop', 'worker'] }],
					['0000000028aaaa', { parts: 'shop' }],
				] as Array<[string, Record<string, unknown>]>
			).map(([id, over]): [string, unknown, string] => [
				id,
				{
					...base,
					id,
					word: 'rotation',
					server: 'web-2',
					direction: 'out',
					address: '203.0.113.2',
					parts: ['shop'],
					...over,
				},
				'a rotation names a server, out or in, its public IPv4 address and its public parts',
			]),
			['0000000018aaaa', [], 'the request names another id'],
		];
		for (const [id, body] of cases) request(id, body);
		request('Not-An-Id', { id: 'Not-An-Id' });
		run();
		expect(existsSync(join(standIn, 'received.txt'))).toBe(false);
		for (const [id, , detail] of cases)
			expect(resultOf(id)).toMatchObject({ outcome: 'refused', detail: expect.stringContaining(detail) });
		expect(existsSync(join(root, 'scaler', 'requests', 'Not-An-Id.json'))).toBe(false);
		expect(existsSync(join(root, 'scaler', 'host', 'results', 'Not-An-Id.json'))).toBe(false);
	});

	it('drops outcomes left over an hour', () => {
		mkdirSync(join(root, 'scaler', 'host', 'results'), { recursive: true });
		const old = join(root, 'scaler', 'host', 'results', '0000000020aaaa.json');
		writeFileSync(old, '{}');
		const hourAgo = new Date(Date.now() - 2 * 60 * 60_000);
		utimesSync(old, hourAgo, hourAgo);
		run();
		expect(existsSync(old)).toBe(false);
	});
});
