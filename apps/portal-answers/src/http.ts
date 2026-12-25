import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

/** The largest POST body taken. */
export const BODY_LIMIT = 64 * 1024;

/** An answer the program gives on purpose: `{ error, message }` (plus anything in `extra`) with its status. */
export class Refusal {
	constructor(
		readonly status: number,
		readonly error: string,
		readonly message: string,
		readonly extra: Record<string, unknown> = {},
	) {}
}
export const INTERNAL = new Refusal(500, 'internal', 'Something went wrong. Try again.');

export function headerOf(req: IncomingMessage, name: string): string | undefined {
	const value = req.headers[name];
	return typeof value === 'string' ? value : undefined;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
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

/** A POST from another site is refused: its Origin, when sent, must be this host (or the portal's dev server). */
function originAllowed(req: IncomingMessage, devOrigin: string | null): boolean {
	const origin = headerOf(req, 'origin');
	if (origin === undefined || origin === devOrigin) return true;
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}

/** What a POST must carry: JSON, a header no other site's page can send, and this site's own Origin. */
export interface BodyRules {
	/** The header a page on another site cannot add without this program's permission, and its value. */
	header: readonly [name: string, value: string];
	devOrigin: string | null;
	limit?: number;
}

/** A POST's JSON body, checked against `schema`, or a refusal saying what is wrong with it. */
export async function jsonBody<T extends z.ZodType>(
	req: IncomingMessage,
	schema: T,
	rules: BodyRules,
): Promise<z.infer<T>> {
	const limit = rules.limit ?? BODY_LIMIT;
	const type = headerOf(req, 'content-type')?.split(';', 1).join('').trim().toLowerCase();
	if (type !== 'application/json')
		throw new Refusal(415, 'content_type', 'Send the body as JSON (content-type: application/json).');
	const [name, value] = rules.header;
	if (headerOf(req, name) !== value) throw new Refusal(403, 'header', `The ${name}: ${value} header is missing.`);
	if (!originAllowed(req, rules.devOrigin))
		throw new Refusal(403, 'origin', 'This address takes changes from its own site only.');
	const raw = await readBody(req, limit);
	if (raw === null) throw new Refusal(413, 'too_large', `The body is larger than ${limit / 1024} KB.`);
	let parsedBody: unknown;
	try {
		parsedBody = JSON.parse(raw.toString('utf8'));
	} catch {
		throw new Refusal(400, 'bad_json', 'The body is not JSON.');
	}
	const parsed = schema.safeParse(parsedBody);
	if (!parsed.success) throw new Refusal(400, 'invalid', z.prettifyError(parsed.error));
	return parsed.data;
}
