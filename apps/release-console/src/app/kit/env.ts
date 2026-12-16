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

/**
 * The Fleet pages (and Server agents, drawn like D2.8), Run › Load balancing and Run › Servers › Scaling (drawn on
 * Fleet's pieces, droplet brief Part 1, 6 and 7), which draw their own title row on every environment.
 */
const OWN_TOP = new Set(['fleet', 'livemap', 'agents', 'tail', 'alerts', 'balancing', 'scaling']);
/**
 * Whether the open screen draws its own title row (Servers Anywhere brief D2/D3): the Fleet pages, on
 * this computer's environment and on a server's.
 */
export function drawsOwnTop(page: string): boolean {
	return OWN_TOP.has(page);
}
