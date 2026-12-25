import { shippedWords } from '@core/accounts/shipped-words.testing';

/** For specs only: payroll's refusals, and the books', in the sentences the admin ships. */
export const PAYROLL_REFUSALS = shippedWords('en', /^((payroll|accounts)_problem|books)_/);
