import { EmployeeModel } from '../models/bank.model';
import { EMPLOYEE_LOGIN_KEY } from '../models/guarded-indexes';

/**
 * Migration 0069. One login is linked to at most one employee (`once-per.ts`): My attendance, a person's own calendar
 * and their leave find the employee by the login. The rule was not kept before, so the employees are read first. A
 * unique key cannot be built over rows that already break it: where a login is linked to more than one employee, each
 * is named in the answer for a person, who takes the login off all but the right one on Payroll › Employees, and the
 * key waits. Nothing is unlinked or changed here. Where no login is linked twice, the key is built by name.
 *
 * Safe to run twice: a key in place is left alone, a key that waited is tried again, and the listing only reads.
 */

interface Twice {
	_id: string;
	names: string[];
}

/** How many logins the answer names. */
const NAMED = 10;

export async function keepOneLoginPerEmployee(): Promise<string> {
	const rows = EmployeeModel.collection;
	const live = await rows.indexes().catch((error: unknown) => {
		// A database with no employee yet has no collection to ask.
		if ((error as { code?: number }).code === 26) return [];
		throw error;
	});
	if (live.some((index) => index.name === EMPLOYEE_LOGIN_KEY.name)) return 'employee logins: the key is in place';
	const twice = await rows
		.aggregate<Twice>([
			{ $match: EMPLOYEE_LOGIN_KEY.partialFilterExpression },
			{ $group: { _id: '$userId', names: { $push: '$name' } } },
			{ $match: { 'names.1': { $exists: true } } },
			{ $sort: { _id: 1 } },
		])
		.toArray();
	if (twice.length)
		return `FOR A PERSON: employee logins: ${twice.length} ${twice.length === 1 ? 'login is' : 'logins are'} linked to more than one employee, so the key waits. On Payroll › Employees take the login off all but the right person (${twice
			.slice(0, NAMED)
			.map((row) => `${row._id}: ${row.names.join(', ')}`)
			.join('; ')}${twice.length > NAMED ? `; and ${twice.length - NAMED} more` : ''}). Nothing was changed`;
	try {
		await rows.createIndex(EMPLOYEE_LOGIN_KEY.key, {
			name: EMPLOYEE_LOGIN_KEY.name,
			unique: true,
			partialFilterExpression: EMPLOYEE_LOGIN_KEY.partialFilterExpression,
		});
	} catch (error) {
		// The release before this one still serves meanwhile and may have linked a login twice after the read above.
		if ((error as { code?: number }).code !== 11000) throw error;
		return 'FOR A PERSON: employee logins: a login was linked to a second employee while the key was being built, so the key waits; run the step again';
	}
	return 'employee logins: the key was built';
}
