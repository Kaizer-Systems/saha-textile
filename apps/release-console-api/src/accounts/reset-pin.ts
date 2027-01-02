import { AccountCodes } from './account-codes.js';
import { AccountsStore } from './accounts-store.js';
import { consoleOrigin } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

/**
 * A forgotten PIN when nobody else can reset it (brief "Console Sign-in and Access"): makes a code for the account, on
 * the computer that runs the console, for `/join`. Answers the lines to print. With several accounts it needs to be
 * told whose, by login ID or email.
 */
export function resetPin(typed: string | undefined, store = new ConsoleStore()): string[] {
	const accounts = new AccountsStore(store);
	const all = accounts.all();
	const one = typed === undefined ? (all.length === 1 ? all[0] : undefined) : accounts.find(typed);
	if (!all.length) return ['This console has no account yet: open it and choose its first PIN.'];
	if (!one)
		return typed === undefined
			? [
					'This console has several accounts. Another one can reset the PIN on Console settings › Accounts,',
					'or say whose it is: pnpm console:reset-pin <login ID or email>',
				]
			: [`No account uses “${typed}”.`];
	const made = store.step(() => {
		store.audit(
			null,
			'account-code',
			`A code for ${one.name || 'the first account'} to choose a new PIN, made on this computer`,
		);
		return new AccountCodes(store).make('reset', one.id, one, null, consoleOrigin());
	});
	const page = new URL('/join', made.url).href;
	return [
		`Open ${page} and type ${made.code}, or open this link:`,
		made.url,
		'It works once, for 5 minutes. The old PIN works until a new one is chosen.',
	];
}
