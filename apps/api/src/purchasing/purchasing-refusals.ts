import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { EntryProblem, RefusalValues } from '@saha-textile/core-domain';

export type { RefusalValues };

/** One refusal as it travels in the answer (`FieldIssue` in the contracts). */
export interface RefusalIssue {
	path: string[];
	message: string;
	code: string;
	params?: RefusalValues;
}

/**
 * One refusal the admin can show next to the thing it is about. `code` is what the admin has words for in both
 * languages (`pur_problem_<code>`, kept whole by `pnpm check:refusal-words`), with `values` put into them; `detail` is
 * the English sentence, for the log and for a code a screen doesn't know. The admin writes a value the way its own
 * figures read, by the ending of its name: `…Qty` is a stock quantity (pieces, or tenths of a metre when `soldBy` is
 * `metre`), `…INR` is rupees, `…On` is a day and `…At` an instant. Any other value is put in as it is.
 */
export function refusalIssue(
	code: string,
	detail: string,
	target: string | null = null,
	values?: RefusalValues,
): RefusalIssue {
	return {
		path: target ? [code, target] : [code],
		message: detail,
		code,
		...(values ? { params: values } : {}),
	};
}

/** The answer's body for one refusal: hand it to the exception whose status fits. */
export const refusalBody = (issue: RefusalIssue) => ({ message: issue.code, issues: [issue] });

/** A step refused, with its reason and the thing it is about. */
export const refuse = (
	code: string,
	detail: string,
	target: string | null = null,
	values?: RefusalValues,
): BadRequestException => new BadRequestException(refusalBody(refusalIssue(code, detail, target, values)));

/** A step this person may not do. */
export const notAllowed = (
	code: string,
	detail: string,
	target: string | null = null,
	values?: RefusalValues,
): ForbiddenException => new ForbiddenException(refusalBody(refusalIssue(code, detail, target, values)));

/** Several refusals at once (a goods check with three lines wrong), named by the first. */
export const refuseAll = (issues: readonly RefusalIssue[]) =>
	new BadRequestException({ message: issues[0]?.code ?? 'refused', issues });

/** One of core's problems as an issue: the line it is about, else `target`. */
export const problemIssue = <Code extends string>(problem: EntryProblem<Code>, target: string | null = null) =>
	refusalIssue(problem.code, problem.detail, problem.lineId ?? target, problem.values);

/** A step refused for one of core's problems. */
export const refuseProblem = <Code extends string>(problem: EntryProblem<Code>, target: string | null = null) =>
	new BadRequestException(refusalBody(problemIssue(problem, target)));

/** What the purchases and stock pages can't find any more, and the code each is worded by. */
const NOT_FOUND = {
	Adjustment: 'adjustment_not_found',
	Category: 'category_not_found',
	Hold: 'hold_not_found',
	Item: 'item_not_found',
	'Opening stock': 'opening_stock_not_found',
	Payment: 'supplier_payment_not_found',
	Product: 'product_not_found',
	'Purchase entry': 'purchase_entry_not_found',
	'Purchase order': 'purchase_order_not_found',
	'Purchase return': 'purchase_return_not_found',
	Request: 'adjustment_request_not_found',
	'Stock count': 'stock_count_not_found',
	Supplier: 'supplier_not_found',
} as const;

/** The not-found body of one of them; the place guard answers with the same one (`PlaceResolvers`). */
export const missingBody = (what: keyof typeof NOT_FOUND) => ({
	message: `${what} not found`,
	issues: [refusalIssue(NOT_FOUND[what], `${what} not found`)],
});

export const missing = (what: keyof typeof NOT_FOUND) => new NotFoundException(missingBody(what));
