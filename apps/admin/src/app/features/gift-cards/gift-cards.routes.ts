import { Routes } from '@angular/router';

import { GiftCardPage } from './gift-card-page';
import { GiftCardsList } from './gift-cards-list';

/** Customers › Gift cards (brief "Gift cards", A1 and A2). */
export default [
	{ path: '', component: GiftCardsList },
	{ path: ':id', component: GiftCardPage },
] as Routes;
