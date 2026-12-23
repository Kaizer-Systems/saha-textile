import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { ChangeSignalPort, ChangeSignalWatch } from '@saha-textile/core-domain';

import { type ClusterOptions, errorText } from './cluster-config';
import { CHANGE_SIGNAL_PORT, CLUSTER_OPTIONS } from './cluster-tokens';
import { Draining } from './draining';

/** A value kept in one copy's memory, dropped whenever its topic changes in any copy, and never older than its maximum. */
export interface SignalledCache<T> {
	/** The held value, or a fresh load when empty, older than its maximum age, or its topic changed (one load at a time). */
	get(): Promise<T>;
	/** Drops the held value in this copy only (`ChangeSignals.bump` does it for every copy). */
	invalidate(): void;
}

export interface SignalledCacheOptions {
	/** Declared maximum staleness, even if every signal were lost. */
	readonly maxAgeMs: number;
}

/** The cache itself: one load at a time; a load that a change overtook is handed to its callers but not kept. */
export class SignalledValue<T> implements SignalledCache<T> {
	private held: { value: T; at: number } | null = null;
	private loading: Promise<T> | null = null;
	private generation = 0;

	constructor(
		private readonly load: () => Promise<T>,
		private readonly maxAgeMs: number,
		private readonly now: () => number = Date.now,
	) {}

	get(): Promise<T> {
		if (this.held && this.now() - this.held.at < this.maxAgeMs) return Promise.resolve(this.held.value);
		if (this.loading) return this.loading;
		const generation = this.generation;
		const startedAt = this.now();
		const loading: Promise<T> = this.load()
			.then((value) => {
				if (generation === this.generation) this.held = { value, at: startedAt };
				return value;
			})
			.finally(() => {
				if (this.loading === loading) this.loading = null;
			});
		this.loading = loading;
		return loading;
	}

	invalidate(): void {
		this.generation += 1;
		this.held = null;
		this.loading = null;
	}
}

type Listener = (version: number) => void;

/**
 * How copies learn of a change (owner pick R3-B d, 16 Dec 2026): the saving copy raises the topic's version in its
 * change record; every copy follows the records through a MongoDB change stream, and re-reads the versions of the
 * topics it holds every 30 seconds, so a dropped stream never leaves a copy stale. A stream that fails is opened
 * again at the next re-read. Without timers (tests, scripts) caches still work: they reload after their maximum age,
 * and a raise in this copy drops them at once.
 */
@Injectable()
export class ChangeSignals implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger('ChangeSignals');
	private readonly known = new Map<string, number>();
	private readonly listeners = new Map<string, Set<Listener>>();
	private stream: ChangeSignalWatch | null = null;
	private timer: NodeJS.Timeout | undefined;
	private running = false;

	constructor(
		@Inject(CHANGE_SIGNAL_PORT) private readonly port: ChangeSignalPort,
		@Inject(CLUSTER_OPTIONS) private readonly options: Pick<ClusterOptions, 'timers' | 'rereadMs'>,
		draining: Draining,
	) {
		draining.onDrain(() => this.stop());
	}

	onApplicationBootstrap(): void {
		if (this.options.timers) this.start();
	}

	async onApplicationShutdown(): Promise<void> {
		await this.stop();
	}

	/** Opens the change stream and starts the re-read. */
	start(): void {
		if (this.running) return;
		this.running = true;
		this.follow();
		this.arm();
	}

	async stop(): Promise<void> {
		this.running = false;
		clearTimeout(this.timer);
		const stream = this.stream;
		this.stream = null;
		await stream?.close().catch(() => undefined);
	}

	/** Records a change of `topic`: this copy drops its caches at once, every other copy within moments. Never throws. */
	async bump(topic: string): Promise<void> {
		try {
			this.seen(topic, await this.port.bump(topic));
		} catch (error) {
			this.logger.warn(
				`The change of ${topic} was not recorded (${errorText(error)}); other copies catch up by age.`,
			);
			this.notify(topic, this.known.get(topic) ?? 0);
		}
	}

	/** A cache dropped whenever any of its topics changes. */
	cache<T>(
		topic: string | readonly string[],
		load: () => Promise<T>,
		options: SignalledCacheOptions,
	): SignalledCache<T> {
		const cache = new SignalledValue(load, options.maxAgeMs);
		for (const each of typeof topic === 'string' ? [topic] : topic) this.onChange(each, () => cache.invalidate());
		return cache;
	}

	/** Runs `listener` on every change of `topic` seen; returns an unsubscribe. */
	onChange(topic: string, listener: Listener): () => void {
		let set = this.listeners.get(topic);
		if (!set) {
			set = new Set();
			this.listeners.set(topic, set);
		}
		set.add(listener);
		return () => set.delete(listener);
	}

	/** One re-read of every topic a cache or listener follows. */
	async reread(): Promise<void> {
		const topics = [...this.listeners.keys()];
		if (!topics.length) return;
		try {
			const versions = await this.port.versions(topics);
			for (const topic of topics) this.seen(topic, versions[topic] ?? 0);
		} catch (error) {
			this.logger.warn(`Change records not re-read (${errorText(error)}).`);
		}
	}

	/** A version seen by the stream, the re-read or a raise. The first sighting of a topic counts as a change. */
	private seen(topic: string, version: number): void {
		if (this.known.get(topic) === version) return;
		this.known.set(topic, version);
		this.notify(topic, version);
	}

	private notify(topic: string, version: number): void {
		for (const listener of this.listeners.get(topic) ?? []) {
			try {
				listener(version);
			} catch (error) {
				this.logger.warn(`A listener of ${topic} failed (${errorText(error)}).`);
			}
		}
	}

	private follow(): void {
		if (!this.running || this.stream) return;
		try {
			this.stream = this.port.watch(
				(topic, version) => this.seen(topic, version),
				(error) => {
					this.stream = null;
					this.logger.warn(
						`The change stream stopped (${errorText(error)}); re-reading every 30 s until it is back.`,
					);
				},
			);
		} catch (error) {
			this.logger.warn(`The change stream did not open (${errorText(error)}); re-reading every 30 s.`);
		}
	}

	private arm(): void {
		this.timer = setTimeout(() => {
			void this.reread().finally(() => {
				if (!this.running) return;
				this.follow();
				this.arm();
			});
		}, this.options.rereadMs);
		this.timer.unref();
	}
}
