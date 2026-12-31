/** Lets each call of these methods take a moment, and tells how many of them ran at the same time at most. */
export function mostAtOnce<Target extends object>(target: Target, ...names: (keyof Target & string)[]): () => number {
	let [now, most] = [0, 0];
	for (const name of names) {
		const real = (target[name] as (...args: unknown[]) => unknown).bind(target);
		Object.assign(target, {
			[name]: async (...args: unknown[]) => {
				now += 1;
				most = Math.max(most, now);
				await new Promise((done) => setTimeout(done, 1));
				now -= 1;
				return real(...args);
			},
		});
	}
	return () => most;
}
