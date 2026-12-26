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

/** A refusal that names a limit only while one is in force: its words without the figure are a sentence of their own. */
const WITHOUT_FIGURE: Readonly<Record<string, string>> = {
	counter_address_needed: 'counter_address_needed_gstin',
};

/** The code of an order's paper whose words are kept by the reason behind it. */
const OF_PAPERS = /^(invoice_problem|credit_note_problem|credit_note_refund_undo_refused):/;

/** What a sentence still lacks once the refusal's values are in it; their endings are dropped as the admin drops them. */
function lacks(sentence: string, params: Record<string, unknown>): string[] {
	const sent = new Set(Object.keys(params).map((name) => name.replace(/(Qty|INR|On|At)$/, '')));
	// What is still open at a location, each with its count, is one list on the screen.
	if (sent.size) sent.add('list');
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
			// An order's papers name the reason and the piece in the code itself (`invoice_problem:hsn_missing:ST-KAT-0901`).
			const [name = '', ...values] = String(code).replace(OF_PAPERS, '').split(':');
			const named = values.length ? { sku: values.at(-1), ...params } : params;
			const said = prefixes
				.flatMap((prefix) => [`${prefix}${name}`, `${prefix}${WITHOUT_FIGURE[name]}`])
				.filter((key) => key in SHIPPED[0]!);
			const open = said.map((key) =>
				SHIPPED.flatMap((words) =>
					lacks(words[key] ?? '{{bengali}}', /^(ret|inv|tr)_problem_/.test(key) ? named : params),
				),
			);
			if (said.length && open.every((names) => names.length))
				throw new Error(`"${said[0]}" can't be said in full: nobody sends ${open[0]?.join(', ')}`);
		}
	};
}
