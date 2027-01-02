import {
	CommissionEntry,
	CommissionRuleSet,
	type CommissionException,
	type CommissionRuleSetVersion,
	type CommissionSettings,
	type Employee,
	type Location,
} from '@saha-textile/contracts';
import { PREMADE_COMMISSION_RULE_SETS, type CommissionRepository } from '@saha-textile/core-domain';

/**
 * The commission store in memory for the api-selling tests, with the rules the real one keeps: a guarded write over the
 * revision (or version) read, one entry per key, and an answer of false when somebody else was first. `beaten` makes
 * the next guarded write find exactly that, as when two people press at once.
 */
export class CommissionMemory implements CommissionRepository {
	ruleSets = new Map<string, CommissionRuleSet>();
	versions: CommissionRuleSetVersion[] = [];
	settings: CommissionSettings | null = null;
	exceptions: CommissionException[] = [];
	entries = new Map<string, CommissionEntry>();
	/** What a salesman sold in the month before the bill in hand, by employee id. */
	sold = new Map<string, number>();
	/** Set: the next guarded write is answered as if another person had written first, after running this. */
	beaten: (() => void) | null = null;

	private lost(): boolean {
		const first = this.beaten;
		this.beaten = null;
		first?.();
		return !!first;
	}

	listRuleSets = async () => [...this.ruleSets.values()];
	findRuleSet = async (id: string) => this.ruleSets.get(id) ?? null;
	holdRuleSet = async (id: string) => (this.ruleSets.get(id)?.activeVersion ?? null) !== null;
	createRuleSet = async (ruleSet: CommissionRuleSet) => {
		if (this.ruleSets.has(ruleSet.id)) return false;
		this.ruleSets.set(ruleSet.id, ruleSet);
		return true;
	};
	saveRuleSet = async (ruleSet: CommissionRuleSet, expectedRevision: number) => {
		if (this.lost() || this.ruleSets.get(ruleSet.id)?.revision !== expectedRevision) return false;
		this.ruleSets.set(ruleSet.id, ruleSet);
		return true;
	};
	deleteRuleSet = async (id: string, expectedRevision: number) => {
		if (this.lost() || this.ruleSets.get(id)?.revision !== expectedRevision) return false;
		return this.ruleSets.delete(id);
	};
	activate = async (ruleSet: CommissionRuleSet, version: CommissionRuleSetVersion, expectedRevision: number) => {
		if (!(await this.saveRuleSet(ruleSet, expectedRevision))) return false;
		this.versions.push(version);
		return true;
	};
	listVersions = async (ruleSetId: string) =>
		this.versions.filter((v) => v.ruleSetId === ruleSetId).sort((a, b) => b.version - a.version);
	versionsOf = async (ids: readonly string[]) => this.versions.filter((v) => ids.includes(v.ruleSetId));
	createPremadeIfMissing = async () => false;

	getSettings = async () => this.settings;
	saveSettings = async (settings: CommissionSettings, expectedRevision: number) => {
		if (this.lost() || (this.settings?.revision ?? 0) !== expectedRevision) return false;
		this.settings = settings;
		return true;
	};
	listExceptions = async () => this.exceptions;
	saveException = async (exception: CommissionException) => {
		this.exceptions = [...this.exceptions.filter((e) => e.id !== exception.id), exception];
	};
	deleteException = async (id: string) => {
		const before = this.exceptions.length;
		this.exceptions = this.exceptions.filter((e) => e.id !== id);
		return this.exceptions.length < before;
	};

	insertEntries = async (rows: readonly CommissionEntry[]) => {
		const keys = new Set([...this.entries.values()].map((e) => e.key));
		if (rows.some((row) => keys.has(row.key))) throw new Error('commission_entry_exists');
		for (const row of rows) this.entries.set(row.id, row);
	};
	saveEntry = async (entry: CommissionEntry, expectedVersion: number) => {
		if (this.lost() || this.entries.get(entry.id)?.version !== expectedVersion) return false;
		this.entries.set(entry.id, { ...entry, version: expectedVersion + 1 });
		return true;
	};
	entriesForOrder = async (orderId: string) => [...this.entries.values()].filter((e) => e.orderId === orderId);
	entriesFor = async (ids: readonly string[] | null) =>
		[...this.entries.values()].filter((e) => !ids || ids.includes(e.employeeId));
	salesBetween = async (employeeId: string) => this.sold.get(employeeId) ?? 0;

	add(...rows: CommissionEntry[]): this {
		for (const row of rows) this.entries.set(row.id, row);
		return this;
	}
	entry(id: string): CommissionEntry {
		const found = this.entries.get(id);
		if (!found) throw new Error(`no entry ${id}`);
		return found;
	}
}

const AT = '2026-11-02T06:30:00.000Z';

/** The pre-made set "By the line's value", as the brief draws it. */
export const BY_VALUE = PREMADE_COMMISSION_RULE_SETS.find((set) => set.key === 'by-line-value')?.body as NonNullable<
	(typeof PREMADE_COMMISSION_RULE_SETS)[number]
>['body'];
/** The pre-made set "The same percentage on every line": 1% of each line, paid in the sale's month. */
export const ONE_PERCENT = PREMADE_COMMISSION_RULE_SETS.find((set) => set.key === 'same-percent')
	?.body as typeof BY_VALUE;

export const ruleSet = (over: Partial<CommissionRuleSet> = {}): CommissionRuleSet => ({
	...CommissionRuleSet.parse({ id: 'crs_1', name: 'Madhyamgram — sales staff', kind: 'own', draft: ONE_PERCENT }),
	...over,
});

export const version = (over: Partial<CommissionRuleSetVersion> = {}): CommissionRuleSetVersion => ({
	ruleSetId: 'crs_1',
	version: 1,
	body: ONE_PERCENT,
	activatedAt: '2026-04-01T00:00:00.000Z',
	activatedBy: 'adm_1',
	acceptedChanges: [],
	...over,
});

export const person = (over: Partial<Employee> = {}): Employee => ({
	id: 'emp_sohini',
	name: 'Sohini Pal',
	code: 'E015',
	designation: 'Sales',
	department: 'Shop floor',
	userId: null,
	locationId: 'loc_mad',
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: 9_000, da: 0, hra: 0, special: 9_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: AT,
	updatedAt: AT,
	version: 0,
	...over,
});

export const place = (id: string, name: string, over: Partial<Location> = {}): Location =>
	({ id, name, active: true, stateCode: '19', ...over }) as Location;

/** One entry: ₹100 earned on a ₹10,000 line sold on 2 Nov 2026 and due when the 7-day return window has ended. */
export const entry = (over: Partial<CommissionEntry> = {}): CommissionEntry => ({
	...CommissionEntry.parse({
		id: 'ce_1',
		kind: 'earned',
		key: `earn:sale:ord_1:a:${over.id ?? 'ce_1'}`,
		employeeId: 'emp_sohini',
		employeeName: 'Sohini Pal',
		employeeCode: 'E015',
		locationId: 'loc_mad',
		orderId: 'ord_1',
		orderNumber: 'ST-2611-000001',
		invoiceId: 'ti_1',
		invoiceNumber: 'TI/26-27/000381',
		lineId: 'a',
		stepId: 'each-line',
		itemTitle: 'Cotton saree',
		saleDate: '2026-11-02',
		taxableINR: 10_000,
		amountINR: 100,
		earnedINR: 100,
		ruleSetId: 'crs_1',
		ruleSetName: 'Madhyamgram — sales staff',
		ruleSetVersion: 1,
		payDate: '2026-11-09',
		createdAt: AT,
	}),
	...over,
});

/** A minus line for commission already paid: ₹40 of `ce_1` taken back on 5 Dec 2026. */
export const takeBack = (over: Partial<CommissionEntry> = {}): CommissionEntry =>
	entry({
		id: 'ce_back',
		kind: 'takeBack',
		key: `back:cn:cn_1:${over.id ?? 'ce_back'}`,
		amountINR: -40,
		earnedINR: -40,
		taxableINR: -4_000,
		payDate: '2026-12-05',
		takesBack: {
			entryId: 'ce_1',
			creditNoteId: 'cn_1',
			creditNoteNumber: 'CN/26-27/00001',
			reason: 'return',
			paidMonth: '2026-11',
		},
		...over,
	});
