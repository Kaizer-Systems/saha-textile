import { Component, inject, input, signal } from '@angular/core';
import { ReactiveFormsModule, FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';

import { NewsletterSignup, type NewsletterNotice } from '@core/consent/newsletter-signup';
import { INewsLetter } from '@data-access/interfaces/theme.interface';
import { Button } from '@shared/ui/button/button';

import type { NewsletterSectionRef } from '@saha-textile/contracts';

/**
 * The newsletter box (home page, Page Builder strip). Subscribe sends the typed address (a guest: "Check your email",
 * one confirm link) or, signed in, turns email offers on at once; the status line under the box says which (consent
 * brief, approved 23 Dec 2026). The title and line it shows are the words saved with the join.
 */
@Component({
	selector: 'app-newsletter',
	templateUrl: './newsletter.html',
	styleUrls: ['./newsletter.scss'],
	imports: [ReactiveFormsModule, FormsModule, Button, TranslocoModule],
})
export class Newsletter {
	private readonly signup = inject(NewsletterSignup);

	readonly data = input<INewsLetter | null>();
	readonly style = input<string>('basic');
	/** Where staff wrote the title and line (Page Builder); null while the box shows the shop's own words. */
	readonly writtenIn = input<NewsletterSectionRef | null>(null);
	readonly notice = signal<NewsletterNotice | null>(null);
	readonly busy = signal(false);

	async subscribe(email: string): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			const notice = await this.signup.join(email, 'newsletter_box', this.writtenIn());
			if (notice) this.notice.set(notice);
		} finally {
			this.busy.set(false);
		}
	}
}
