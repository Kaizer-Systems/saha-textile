import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { BehaviorSubject } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { EditCustomer } from './edit-customer';

/** Wallet brief W8: the customer page names whose wallet its card shows, from the route. */
describe('the customer page’s wallet owner', () => {
	it('is the customer in the route, and nobody before the route has one', () => {
		const params = new BehaviorSubject(convertToParamMap({ id: 'cus_1' }));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: ActivatedRoute, useValue: { paramMap: params } }] });
		TestBed.overrideComponent(EditCustomer, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(EditCustomer).componentInstance;
		expect(page.owner()).toEqual({ kind: 'customer', id: 'cus_1' });
		params.next(convertToParamMap({}));
		expect(page.owner()).toBeNull();
	});
});
