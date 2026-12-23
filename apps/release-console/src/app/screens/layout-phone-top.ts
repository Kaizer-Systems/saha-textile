import { Injectable, signal } from '@angular/core';

/**
 * How the screen page draws a phone screen's top (layouts brief P3): a screen sets `bare` while its picture draws
 * only the large title, with no environment switch and no tab chips under it (Run › Layout while a move runs).
 */
@Injectable()
export class PhoneTop {
	readonly bare = signal(false);
}
