import type { Msg91Fetch, Msg91ToolResult } from './types.js';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface Msg91HttpClientOptions {
	authKey: string;
	fetchImpl?: Msg91Fetch;
	timeoutMs?: number;
}

/**
 * Thin MSG91 HTTP client: Authkey header, JSON body, no destination logging.
 */
export class Msg91HttpClient {
	private readonly authKey: string;
	private readonly fetchImpl: Msg91Fetch;
	private readonly timeoutMs: number;

	constructor(options: Msg91HttpClientOptions) {
		this.authKey = options.authKey;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	}

	/**
	 * Posts `body` as JSON. The message's id is read by the names MSG91's APIs share (`extractProviderMessageId`);
	 * `readId` reads one API's own answer instead, and only when MSG91 took the message (the SMS Flow answer names its
	 * id `message`, a word that holds a sentence in MSG91's other answers, so it is read there and nowhere else).
	 */
	async postJson(url: string, body: unknown, readId?: (answer: unknown) => string | null): Promise<Msg91ToolResult> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		try {
			const response = await this.fetchImpl(url, {
				method: 'POST',
				headers: {
					accept: 'application/json',
					'content-type': 'application/json',
					authkey: this.authKey,
				},
				body: JSON.stringify(body),
				signal: controller.signal,
			});
			const text = await response.text();
			let parsed: unknown = null;
			if (text) {
				try {
					parsed = JSON.parse(text) as unknown;
				} catch {
					parsed = { raw: text.slice(0, 200) };
				}
			}
			const refused = !response.ok || refusedInside(parsed);
			const providerMessageId = extractProviderMessageId(parsed) ?? (!refused && readId ? readId(parsed) : null);
			if (refused) {
				return {
					ok: false,
					providerMessageId,
					errorMessage: summarizeProviderError(parsed, response.status),
					httpStatus: response.status,
				};
			}
			return {
				ok: true,
				providerMessageId,
				errorMessage: null,
				httpStatus: response.status,
			};
		} catch (err) {
			const message = err instanceof Error ? err.message : 'MSG91 request failed';
			return {
				ok: false,
				providerMessageId: null,
				errorMessage: message,
				httpStatus: 0,
			};
		} finally {
			clearTimeout(timer);
		}
	}
}

/**
 * MSG91 can answer HTTP 200 and still refuse: its email and WhatsApp answers carry `hasError` and `status`
 * (`"success"` when queued), and its older answers `type: "error"`. Any of those saying no is a failure.
 */
function refusedInside(payload: unknown): boolean {
	if (!payload || typeof payload !== 'object') return false;
	const record = payload as Record<string, unknown>;
	const status = record['status'];
	return (
		record['hasError'] === true ||
		(typeof status === 'string' && status !== 'success') ||
		record['type'] === 'error'
	);
}

/** MSG91's email answer names the queued message `data.unique_id`; the other APIs use the older names. */
function extractProviderMessageId(payload: unknown): string | null {
	if (!payload || typeof payload !== 'object') return null;
	const record = payload as Record<string, unknown>;
	for (const key of ['unique_id', 'request_id', 'requestId', 'message_id', 'messageId', 'id']) {
		const value = record[key];
		if (typeof value === 'string' && value.length > 0) return value;
	}
	const nested = record['data'];
	if (nested && typeof nested === 'object') {
		return extractProviderMessageId(nested);
	}
	return null;
}

/** The first error MSG91 lists (`errors` is text, a list or a field-by-field map), then its message. */
function summarizeProviderError(payload: unknown, status: number): string {
	if (payload && typeof payload === 'object') {
		const record = payload as Record<string, unknown>;
		const message =
			firstText(record['errors']) ?? record['message'] ?? record['error'] ?? record['type'] ?? record['status'];
		if (typeof message === 'string' && message.length > 0) {
			return `MSG91 HTTP ${status}: ${message.slice(0, 200)}`;
		}
	}
	return `MSG91 HTTP ${status}`;
}

function firstText(value: unknown): string | null {
	if (typeof value === 'string') return value.length > 0 ? value : null;
	if (!value || typeof value !== 'object') return null;
	for (const item of Object.values(value)) {
		const found = firstText(item);
		if (found) return found;
	}
	return null;
}
