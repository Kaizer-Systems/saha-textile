import { AccountGroup, Ledger, type ChartOfAccounts, type ChartTemplateContent } from '@saha-textile/contracts';
import { chartInstallPlan, type GeneralLedgerRepository, type TransactionContext } from '@saha-textile/core-domain';

/**
 * Adds a chart template's groups and ledgers the books lack, by key (accounts templates AT7, and T3 setting up the
 * books over a chart read before the kind was chosen). Nothing of the company's is renamed, moved or removed: a ledger
 * it already keeps under a template ledger's name takes that ledger's roles instead of getting a second of the name.
 * The whole of it is added with the step of `context`, or nothing. Returns the names of what was added.
 */
export async function addChartItems(
	books: Pick<GeneralLedgerRepository, 'saveGroup' | 'addLedgers' | 'changeLedger'>,
	content: ChartTemplateContent,
	chart: ChartOfAccounts,
	at: string,
	context: TransactionContext,
): Promise<string[]> {
	const plan = chartInstallPlan(content, chart);
	const groupIds = new Map(chart.groups.map((group) => [String(group.systemKey), group.id]));
	const natures = new Map([
		...chart.groups.map((group) => [String(group.systemKey), group.nature] as const),
		...content.groups.map((group) => [group.key, group.nature] as const),
	]);
	for (const [index, group] of plan.groups.entries()) {
		const id = `grp_${group.key}`;
		await books.saveGroup(
			AccountGroup.parse({
				id,
				systemKey: group.key,
				name: group.name,
				parentId: group.parentKey ? (groupIds.get(group.parentKey) ?? `grp_${group.parentKey}`) : null,
				nature: group.nature,
				tradingAccount: group.tradingAccount,
				roles: group.roles,
				order: chart.groups.length + index,
				createdAt: at,
				updatedAt: at,
			}),
			context,
		);
		groupIds.set(group.key, id);
	}
	// A ledger's group is in the books or this content (publishing checks the chart is whole).
	const added = plan.ledgers.map((ledger) =>
		Ledger.parse({
			id: `led_${ledger.key}`,
			systemKey: ledger.key,
			name: ledger.name,
			groupId: groupIds.get(ledger.groupKey),
			nature: natures.get(ledger.groupKey),
			handPosting: ledger.handPosting,
			roles: ledger.roles,
			createdAt: at,
			updatedAt: at,
		}),
	);
	await books.addLedgers(added, context);
	for (const { ledger, roles } of plan.adopts)
		await books.changeLedger({ ...ledger, roles, updatedAt: at }, ledger.updatedAt, context);
	return [...plan.groups, ...plan.ledgers].map((item) => item.name);
}
