import type { ConsoleMenu } from '../menu/menu.types';

/**
 * Whether a repository screen is about one environment (owner, 23 Nov, "Yes, as planned"): Ship ›
 * Release, Run, Watch, the repository's own menus (Shop) and Secrets. There the top bar's switch
 * applies (and the phone shows its own switch under the title); elsewhere it stays dimmed.
 */
export function usesEnvironment(menu: ConsoleMenu | null, page: string): boolean {
	if (!menu) return false;
	for (const g of menu.menu)
		for (const sub of g.subs) {
			if (!sub.items.includes(page)) continue;
			const group = g.label.toLowerCase();
			return (
				!!g.own ||
				group === 'run' ||
				group === 'watch' ||
				group.startsWith('secrets') ||
				(group === 'ship' && (sub.label ?? '').toLowerCase() === 'release')
			);
		}
	return false;
}

/** The Fleet pages, which draw their own title row as the approved D2 and D3 pictures do. */
const OWN_TOP = new Set(['fleet', 'livemap']);
/**
 * Whether the open screen draws its own title row (Servers Anywhere brief D2/D3): the Fleet pages on
 * an environment on this computer. On a server's environment they show the server page, titled as usual.
 */
export function drawsOwnTop(
	page: string,
	environments: readonly { name: string; cloudId: string | null }[] | undefined,
	env: string,
): boolean {
	return OWN_TOP.has(page) && (environments?.find((e) => e.name === env)?.cloudId ?? null) === null;
}
