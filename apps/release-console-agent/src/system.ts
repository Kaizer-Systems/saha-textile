/**
 * The server's system and Docker's version for D2.3's title tags (round-7 brief Q6 A): the host's /etc/os-release
 * (mounted read-only into the agent: a text file, no Docker call) and Docker's own `/version` (one more read-only call
 * on the agent's fixed list). Both change only with an upgrade, so they are read at most every 10 minutes.
 */

/** `/etc/os-release` → "Ubuntu 24.04" (its NAME and VERSION_ID), else its PRETTY_NAME; null when it says neither. */
export function osName(text: string): string | null {
	const field = (key: string) => {
		const m = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
		return m ? (m[1] as string).trim().replace(/^(["'])(.*)\1$/, '$2') : '';
	};
	const name = field('NAME');
	const version = field('VERSION_ID');
	const words = name && version ? `${name} ${version}` : field('PRETTY_NAME');
	return words ? words.slice(0, 80) : null;
}

/** Docker's `/version` answer → its version ("29.1.2"); null when it has none. */
export function dockerVersion(answer: unknown): string | null {
	const v = answer && typeof answer === 'object' ? (answer as Record<string, unknown>)['Version'] : null;
	return typeof v === 'string' && v ? v.slice(0, 40) : null;
}
