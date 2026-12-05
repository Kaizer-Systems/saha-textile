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

/** Fleet pages that draw their own title row on every environment (they read a server too). */
const OWN_TOP = new Set(['tail', 'alerts']);
/** Fleet pages that draw their own title row on this computer's environment only, for now. */
const OWN_TOP_HERE = new Set(['fleet', 'livemap']);
/**
 * Whether the open screen draws its own title row (Servers Anywhere brief D2/D3): Live logs and Alerts
 * everywhere; Fleet and Live map on an environment on this computer (on a server's they show the
 * server page, titled as usual).
 */
export function drawsOwnTop(
	page: string,
	environments: readonly { name: string; cloudId: string | null }[] | undefined,
	env: string,
): boolean {
	if (OWN_TOP.has(page)) return true;
	return OWN_TOP_HERE.has(page) && (environments?.find((e) => e.name === env)?.cloudId ?? null) === null;
}
