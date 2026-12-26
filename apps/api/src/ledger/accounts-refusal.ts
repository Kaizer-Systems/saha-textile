import { ConflictException } from '@nestjs/common';
import { StaleVersionError } from '@saha-textile/core-domain';

import { type CodedRefusalIssue, codedRefusal } from '../common/coded-refusal';

/**
 * An accounts refusal the admin explains in its own words (`rf_problem_…`, `inv_problem_…`, `si_problem_…`). The error
 * filter sends only `issues[]`, never an exception's message, so the code travels as the issue, as `codedRefusal`
 * does; it is also the issue's text and the exception's own message, which is what the screens' word keys are found by.
 *
 *   throw new ConflictException(accountsRefusal('self_invoice_changed'));
 */
export function accountsRefusal(
	code: string,
	/** Plain values the screen puts into its own words (a late document's `bookOn` day). */
	params?: Record<string, string | number>,
): { message: string; issues: CodedRefusalIssue[] } {
	return { ...codedRefusal(code, code, 'request', params), message: code };
}

/**
 * For a save of settings read some time before: somebody saved since, so nothing is written, and the answer is a conflict
 * the page has words for. Any other failure stays itself.
 *
 *   await this.repo.saveSettings(next, expectedUpdatedAt).catch(savedMeanwhile('edoc_settings_changed'));
 */
export const savedMeanwhile =
	(code: string) =>
	(error: unknown): never => {
		if (error instanceof StaleVersionError) throw new ConflictException(accountsRefusal(code));
		throw error;
	};
