import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { type FollowedUp, LayoutsService } from './layouts.service.js';
import { PushEvents } from '../push/push-events.js';

/** How often saved layouts are looked at for their finished deploy. */
export const SETTLE_MS = 60_000;

/**
 * Watches each saved layout's deploy (the lead's 7 Dec follow-up g): once it has finished on every server, the
 * layouts service removes the old Cloud Firewall allowances and moves public names (LayoutsService.followUp, logged
 * in the activity), and the outcome goes to the devices as a push (PushEvents, which keeps quiet hours).
 */
@Injectable()
export class LayoutSettle implements OnModuleInit, OnModuleDestroy {
	private timer: ReturnType<typeof setInterval> | null = null;
	private running = false;

	constructor(
		private readonly layouts: LayoutsService,
		private readonly events: PushEvents,
	) {}

	onModuleInit(): void {
		this.timer = setInterval(() => void this.tick(), SETTLE_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** One look at every saved layout still waiting; one run at a time. */
	async tick(now = Date.now()): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			for (const row of this.layouts.waitingFollowUps())
				await this.layouts.followUp(row, (out) => this.tell(out, now)).catch(() => null);
		} finally {
			this.running = false;
		}
	}

	private tell(out: FollowedUp, now: number): void {
		this.events.note(
			{
				id: out.id,
				kind: out.state === 'settled' ? 'layout-settled' : 'layout-failed',
				where: out.label,
				body: (out.state === 'settled'
					? `The layout's deploy finished: ${out.words || 'nothing left to change'}.`
					: `The layout's deploy finished, but ${out.words}`
				).slice(0, 240),
				url: out.url,
			},
			now,
		);
	}
}
