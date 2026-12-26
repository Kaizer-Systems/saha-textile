import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { type Login, hashPin } from '../src/logins.js';
import { type Box, type QuestionsFile, boxSchema, parseQuestions } from '../src/questions.js';
import type { Person } from '../src/store.js';

/** The repo's root, from this folder. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** A small made-up round 2 page with every kind of question the real one has: plain, in parts, a table to fill in. */
export const ROUND_2 = `---
title: 'Sample'
---

**How to answer.** Tick one.

## A. First

### A1. Coins

Coins never expire.

**A1.1** How are coins treated?

- **(a) A discount.**
- **(b) A payment (Recommended).**
- **(c) Custom.**

**A1.2** Two points:

(i) First point.

- **(a) Yes.**
- **(b) No.**

(ii) Second point.

- **(a) Short.**
- **(b) Long.**

## B. Second

**B1.1** Fill in the table.

| Item | HSN | Notes |
| --- | --- | --- |
| Saree | | |
| Fabric | 5007 | done |

- **(a) You fill it in (Recommended).**
- **(b) Custom.**

**B6.4** An old question, moved.

- **(a) Yes.**
- **(b) No.**
`;

export const ROUND_4 = `## W. Changes

**W1.4** A new question.

- **(a) Always a credit note.**
- **(b) Custom.**
`;

interface LiveQuestionsCode {
	readRound(
		round: { key: string; title: string; file: string },
		source: string,
	): { round: unknown; questions: object };
	readLinks(raw: unknown, questions: object): unknown;
}

/** The questions file for the two sample pages, made by the repo's own live-questions.mjs. */
export async function sampleQuestions(): Promise<QuestionsFile> {
	const code = (await import(
		pathToFileURL(join(ROOT, 'scripts/ca-questionnaire/live-questions.mjs')).href
	)) as LiveQuestionsCode;
	const two = code.readRound({ key: 'r2', title: 'Rounds 2 and 3', file: 'r2.mdx' }, ROUND_2);
	const four = code.readRound({ key: 'r4', title: 'Round 4', file: 'r4.mdx' }, ROUND_4);
	const questions = { ...two.questions, ...four.questions };
	return parseQuestions({
		rounds: [two.round, four.round],
		questions,
		links: code.readLinks({ moved: { 'r2:B6.4': 'r4:W1.4' }, changes: {} }, questions),
	});
}

/** Two made-up follow-up boxes, as their file holds them: two answers that disagree, and one that needs details. */
export const BOXES = [
	{
		of: ['r2:B1.1'],
		tone: 'more',
		text: 'Which codes?',
		why: 'The table is empty.',
		need: 'A code for the saree.',
		table: { head: ['Item', 'Code'], rows: [['Saree', '']] },
		options: [
			['In the table.', 'For: exact.'],
			['Something else.', 'Please write it in the box.'],
		],
	},
	{
		of: ['r2:A1.2', 'r2:A1.1'],
		tone: 'conflict',
		text: 'One way or the other?',
		why: 'A1.1 says one thing, A1.2 another.',
		options: [['As A1.1.', '']],
	},
];

/** Those boxes as questions, made by the repo's own live-boxes.mjs, in page order. */
export async function sampleBoxes(): Promise<Box[]> {
	const code = (await import(pathToFileURL(join(ROOT, 'scripts/ca-questionnaire/live-boxes.mjs')).href)) as {
		boxQuestions(list: unknown, live: QuestionsFile): unknown[];
	};
	return code.boxQuestions(BOXES, await sampleQuestions()).map((box) => boxSchema.parse(box));
}

/** A fresh folder under the system's temporary folder, and a way to remove it. */
export function tempFolder(): { dir: string; remove: () => void } {
	const dir = mkdtempSync(join(tmpdir(), 'saha-textile-portal-service-'));
	return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Writes the sample questions file into `dir`; answers its path. */
export async function writeSampleQuestions(dir: string): Promise<string> {
	const file = join(dir, 'questions.json');
	writeFileSync(file, JSON.stringify(await sampleQuestions()));
	return file;
}

export const DEVELOPER: Person = { email: 'dev@example.test', role: 'developer', login: 'dev' };
export const OWNER: Person = { email: 'owner@example.test', role: 'owner', login: 'owner@example.test' };
export const CA: Person = { email: 'ca@example.test', role: 'ca', login: 'ca@example.test' };

/** The PIN every made-up login has, and its hash (made once: hashing is slow on purpose). */
export const PIN = '204816';
const HASH = hashPin(PIN);
const NAMES = { developer: 'Dev Person', owner: 'Owner Person', ca: 'CA Person' };
/** The logins of the three people above. */
export const LOGINS: Login[] = [DEVELOPER, OWNER, CA].map(({ email, role, login }) => ({
	id: login,
	email,
	name: NAMES[role],
	role,
	pin: HASH,
}));

/** An empty answer to `qkey`'s question, as the page sends it. */
export function emptyContent(qhash: string) {
	return { ticked: [] as string[], note: '', status: null, statusNote: '', cells: {}, qhash };
}

/** A made-up Cloudflare Access team: its signing key, its keys document, and tokens it signs. */
export function accessTeam(kid = 'key-1') {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const jwk = publicKey.export({ format: 'jwk' });
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
	return {
		certs: { keys: [{ ...jwk, kid }] },
		/** A token with `claims`, signed by this team's key (or the header given). */
		token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid }): string {
			const body = `${encode(header)}.${encode(claims)}`;
			return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
		},
	};
}
