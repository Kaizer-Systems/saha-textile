import { type AccountDetails, accountDetailsSchema } from '@saha-textile/release-console-contracts';

/** What an account is known by, in the order every form asks for it. */
export type DetailKey = 'name' | 'email' | 'login';
export type DetailErrors = Partial<Record<DetailKey, string>>;
export type DetailsTyped = Record<DetailKey, string>;

const WORDS: Record<DetailKey, string> = {
	name: 'Type a name.',
	email: 'Type an email address, like name@example.com.',
	login: 'Use 2 to 32 letters, digits, dots, dashes or underscores.',
};

/** The details as the console keeps them, or what to say under each field that is not right. */
export function checkDetails(typed: DetailsTyped): { details: AccountDetails } | { errors: DetailErrors } {
	const checked = accountDetailsSchema.safeParse(typed);
	if (checked.success) return { details: checked.data };
	const wrong = new Set(checked.error.issues.map((i) => i.path[0] as DetailKey));
	return { errors: Object.fromEntries([...wrong].map((key) => [key, WORDS[key]])) };
}
