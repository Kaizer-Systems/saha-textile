import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException } from '@nestjs/common';

/** The sentences the admin ships, one map for each of its languages. */
const SHIPPED = ['en', 'bn'].map(
	(lang) =>
		JSON.parse(readFileSync(join(__dirname, `../../admin/public/assets/i18n/${lang}.json`), 'utf8')) as Record<
			string,
			string
		>,
);

/** Words an order's screens make of a value: a reason by its own sentence, a country by its name. */
const MADE_OF: Readonly<Record<string, string>> = { why: 'reason', country: 'countryCode' };

/** What a sentence still lacks once the refusal's values are in it; their endings are dropped as the admin drops them. */
function lacks(sentence: string, params: Record<string, unknown>): string[] {
	const sent = new Set(Object.keys(params).map((name) => name.replace(/(Qty|INR|On|At)$/, '')));
	return [...sentence.matchAll(/\{\{\s*(\w+)\s*\}\}/g)]
		.map((named) => String(named[1]))
		.filter((name) => !sent.has(MADE_OF[name] ?? name));
}

/**
 * Called once at the top of a test file: every refusal its services give, as they give it, must be sayable in full. The
 * sentence the admin has for its code under one of `prefixes` (the screens these services answer to) names only values
 * the refusal carries, in English and in Bengali. A sentence that asks for a figure nobody sends fails the test that
 * reaches the refusal, where a list of keys would not show it. Whether a code has words at all is
 * `pnpm check:refusal-words`.
 */
export function refusalsInWords(...prefixes: string[]): void {
	const shown = HttpException.prototype.initMessage;
	HttpException.prototype.initMessage = function initMessage(this: HttpException): void {
		shown.call(this);
		const { issues = [] } = Object(this.getResponse()) as {
			issues?: { code?: string; message?: string; params?: Record<string, unknown> }[];
		};
		// A request the contract refused carries its code as the message (`ZodValidationPipe`).
		for (const { message, code = message, params = {} } of issues) {
			const said = prefixes.map((prefix) => `${prefix}${code}`).filter((key) => key in SHIPPED[0]!);
			const open = said.map((key) => SHIPPED.flatMap((words) => lacks(words[key] ?? '{{bengali}}', params)));
			if (said.length && open.every((names) => names.length))
				throw new Error(`"${said[0]}" can't be said in full: nobody sends ${open[0]?.join(', ')}`);
		}
	};
}
