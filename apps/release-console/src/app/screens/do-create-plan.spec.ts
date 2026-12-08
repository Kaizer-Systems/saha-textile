import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { DoCard } from './do-create-card';
import { CHIP_ON, DoPlanPhone, dollars, limitedWords, phoneWords } from './do-create-phone';
import { DoPlanCard, FOLD, foldRows } from './do-create-plan';
import { type PlanAt, openAt, planCatalog, planView } from './do-create-plans';
import { Viewport } from '../kit/viewport';

import type { DoCatalog, DoRegion, DoSize } from '@saha-textile/release-console-contracts';

const size = (
	slug: string,
	description: string,
	price: number,
	vcpus: number,
	memoryMb: number,
	diskGb: number,
): DoSize => ({
	slug,
	description,
	family: 'other',
	memoryMb,
	vcpus,
	diskGb,
	transferTb: 4,
	priceMonthly: price,
	priceHourly: price / 672,
	regions: ['sgp1', 'blr1'],
	available: true,
});
const region = (slug: string, name: string, sizes: string[]): DoRegion => ({
	slug,
	name,
	available: true,
	sizes,
	features: [],
});
const BASIC = ['s-1vcpu-512mb-10gb', 's-1vcpu-1gb', 's-1vcpu-2gb', 's-2vcpu-2gb', 's-2vcpu-4gb', 's-4vcpu-8gb'];
const CATALOG: DoCatalog = {
	sizes: [
		size('s-1vcpu-512mb-10gb', 'Basic', 4, 1, 512, 10),
		size('s-1vcpu-1gb', 'Basic', 6, 1, 1024, 25),
		size('s-1vcpu-2gb', 'Basic', 12, 1, 2048, 50),
		size('s-2vcpu-2gb', 'Basic', 18, 2, 2048, 60),
		size('s-2vcpu-4gb', 'Basic', 24, 2, 4096, 80),
		size('s-4vcpu-8gb', 'Basic', 48, 4, 8192, 160),
		size('s-1vcpu-1gb-amd', 'Basic AMD', 7, 1, 1024, 25),
		size('g-2vcpu-8gb', 'General Purpose', 63, 2, 8192, 25),
		size('gd-2vcpu-8gb', 'General Purpose 2x SSD', 68, 2, 8192, 50),
		size('c-2', 'CPU-Optimized', 42, 2, 4096, 25),
	],
	regions: [
		region('sgp1', 'Singapore 1', [
			...BASIC,
			's-8vcpu-16gb',
			's-1vcpu-1gb-amd',
			'g-2vcpu-8gb',
			'gd-2vcpu-8gb',
			'g6_5-2vcpu-8gb',
			'c-2',
			'c-8',
			'so-2vcpu-16gb',
		]),
		region('blr1', 'Bangalore 1', [...BASIC, 'c-48']),
		region('nyc3', 'New York 3', ['g-2vcpu-8gb-intel', 'c-48']),
	],
	images: [],
	sshKeys: [],
	vpcs: [],
	projects: [],
	missing: [],
};
const pc = planCatalog(CATALOG);
const view = (chosen: string, at: PlanAt, region = 'sgp1', env = 'staging') => planView(pc, region, chosen, at, env);
const BASIC_AT: PlanAt = { tab: 'Basic', option: '', disk: 's' };

function card(v: ReturnType<typeof view>, all = false, env = 'staging') {
	TestBed.resetTestingModule();
	const fixture = TestBed.createComponent(DoPlanCard);
	fixture.componentRef.setInput('view', v);
	fixture.componentRef.setInput('environment', env);
	fixture.componentRef.setInput('all', all);
	const seen: string[] = [];
	const c = fixture.componentInstance;
	c.tab.subscribe((t) => seen.push(`tab:${t}`));
	c.option.subscribe((o) => seen.push(`option:${o}`));
	c.plan.subscribe((p) => seen.push(`plan:${p}`));
	c.showAll.subscribe(() => seen.push('all'));
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const click = (text: string, sel = 'button, [role=tab], a') =>
		([...el.querySelectorAll<HTMLElement>(sel)].find((b) => b.textContent?.includes(text)) as HTMLElement).click();
	return { fixture, el, seen, click };
}

describe('Create droplet › Choose a Droplet Plan (laptop)', () => {
	it('folds the list to four plans and the chosen one, until Show all plans', () => {
		const rows = view('s-4vcpu-8gb', BASIC_AT).rows;
		expect(foldRows(rows, false).map((r) => r.plan.slug)).toEqual([...BASIC.slice(0, FOLD), 's-4vcpu-8gb']);
		expect(foldRows(rows, true)).toBe(rows);
		const { el, seen, click } = card(view('s-2vcpu-4gb', BASIC_AT));
		expect(el.textContent).toContain('Show all plans');
		expect(el.textContent).toContain('staging plan');
		// Folded: no note about the dimmed plans yet.
		expect(el.textContent).not.toContain('Increase your limit');
		click('Show all plans');
		expect(seen).toEqual(['all']);
	});

	it("draws DigitalOcean's tabs, CPU options and plans, and says what was chosen", () => {
		const { el, seen, click } = card(view('s-2vcpu-4gb', BASIC_AT), true);
		expect([...el.querySelectorAll('[role=tab]')].map((t) => t.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Basic Shared CPU',
			'General Purpose Dedicated CPU',
			'CPU-Optimized Dedicated CPU',
			'Storage-Optimized Dedicated CPU',
		]);
		expect(el.textContent).not.toContain('Show all plans');
		expect(el.textContent).toContain("Dimmed plans are above this account's limit");
		expect(el.querySelector('a.tc')?.getAttribute('href')).toBe('https://cloud.digitalocean.com/limits');
		click('General Purpose');
		el.querySelector<HTMLElement>('[role=tab]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		click('Premium AMD');
		click('$6.00');
		// A dimmed plan cannot be chosen.
		click('8 vCPU · 16 GB RAM');
		expect(seen).toEqual(['tab:General Purpose', 'tab:Basic', 'option:amd', 'plan:s-1vcpu-1gb']);
	});

	it('draws a dedicated tab’s disk sizes and a CPU option the region lacks, dimmed', () => {
		const { el, seen, click } = card(view('g-2vcpu-8gb', { tab: 'General Purpose', option: '', disk: 'g' }), true);
		expect(el.textContent).toContain('Disk size');
		expect(el.textContent).toContain('not available in SGP1');
		click('Premium Intel');
		click('2× SSD (50 GB)');
		click('6.5× SSD');
		expect(seen).toEqual(['plan:gd-2vcpu-8gb']);
	});

	it('names what the tools plan fits, and only the environment when no fit is known', () => {
		const chip = (el: HTMLElement) => el.querySelector('.chipg.v')?.textContent?.trim();
		const tools = view('s-1vcpu-1gb', BASIC_AT, 'blr1', 'tools');
		expect(chip(card(tools, true, 'tools').el)).toBe('tools plan · console · minimum');
		const unknown = { ...tools, rows: tools.rows.map((r) => (r.envPlan ? { ...r, fit: undefined } : r)) };
		expect(chip(card(unknown, true, 'tools').el)).toBe('tools plan');
		// Another environment's plan never shows a fit.
		expect(chip(card(view('s-2vcpu-4gb', BASIC_AT, 'blr1', 'staging'), true).el)).toBe('staging plan');
	});

	it('marks a layout server’s own plan, from its layout, in its own words (layout-server brief L1)', () => {
		const chip = (el: HTMLElement) => el.querySelector('.chipg.v')?.textContent?.trim();
		const v = planView(pc, 'blr1', 's-1vcpu-2gb', BASIC_AT, 'production', 's-1vcpu-2gb');
		expect(v.rows.filter((r) => r.envPlan).map((r) => r.plan.slug)).toEqual(['s-1vcpu-2gb']);
		const { fixture, el } = card(v, true, 'production');
		fixture.componentRef.setInput('chip', 'layout plan · db-2');
		fixture.detectChanges();
		expect(chip(el)).toBe('layout plan · db-2');
	});

	it('says plainly when no plan of a tab can be made with this account here (D4)', () => {
		const { el } = card(view('s-2vcpu-4gb', openAt(pc, 'sgp1', 'Storage-Optimized').at), true);
		expect(el.querySelector('.card.hot')?.textContent?.replace(/\s+/g, ' ')).toContain(
			"None of the Storage-Optimized plans can be made with this account in SGP1. DigitalOcean's own page says they are currently unavailable in SGP1.",
		);
	});
});

function phone(v: ReturnType<typeof view>, regionSlug = 'sgp1') {
	TestBed.resetTestingModule();
	const fixture = TestBed.createComponent(DoPlanPhone);
	fixture.componentRef.setInput('view', v);
	fixture.componentRef.setInput('regions', CATALOG.regions.slice(0, 2));
	fixture.componentRef.setInput('region', regionSlug);
	const seen: string[] = [];
	const c = fixture.componentInstance;
	c.tab.subscribe((t) => seen.push(`tab:${t}`));
	c.option.subscribe((o) => seen.push(`option:${o}`));
	c.plan.subscribe((p) => seen.push(`plan:${p}`));
	c.pickRegion.subscribe((r) => seen.push(`region:${r.slug}`));
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const click = (text: string, sel = 'button, [role=tab], [role=radio]') =>
		([...el.querySelectorAll<HTMLElement>(sel)].find((b) => b.textContent?.includes(text)) as HTMLElement).click();
	return { el, seen, click };
}

describe('Create droplet › Plan step (phone)', () => {
	it('words a plan with the price large, and one row for every plan that cannot be made here', () => {
		const rows = view('s-2vcpu-4gb', BASIC_AT).rows;
		expect(phoneWords(rows[0] as never)).toEqual({
			title: '1 vCPU · 512 MB',
			sub: '10 GB SSD · 4 TB',
			price: '$4',
			hour: '$0.006/hr',
		});
		expect(phoneWords(view('s-1vcpu-1gb-amd', { ...BASIC_AT, option: 'amd' }).rows[0] as never).sub).toBe(
			'25 GB NVMe SSD · 4 TB',
		);
		expect(dollars(4.5)).toBe('$4.50');
		expect(limitedWords(rows, 'SGP1')).toEqual({
			title: '1 bigger plan above your limit',
			sub: '8 vCPU · Increase your limit ↗',
		});
		const cpu = view('c-2', { tab: 'CPU-Optimized', option: '', disk: 'c' }).rows;
		expect(limitedWords(cpu, 'SGP1')).toEqual({
			title: '2 bigger plans above your limit',
			sub: '8 · 48 vCPU · 48 vCPU not in SGP1 · Increase your limit ↗',
		});
		expect(limitedWords(rows.slice(0, 2), 'SGP1')).toBeNull();
	});

	it('draws the regions, families, CPU option, disk sizes and plans, and says what was chosen', () => {
		const { el, seen, click } = phone(view('g-2vcpu-8gb', { tab: 'General Purpose', option: '', disk: 'g' }));
		expect(el.textContent).toContain('Singapore · SGP1');
		expect(el.textContent).toContain('Basic · shared');
		expect(el.textContent).toContain('Premium Intel · not in SGP1');
		expect(el.textContent).toContain('2× +$5');
		expect(el.textContent).toContain('1 plan · SSD · dedicated CPU');
		expect(el.querySelector('.chipg.c')?.getAttribute('style')).toContain('linear-gradient');
		expect(CHIP_ON).toContain('linear-gradient');
		click('Bangalore', '[role=radio]');
		click('CPU-Optimized', '[role=tab]');
		click('Premium Intel', '[role=radio]');
		click('Regular Intel', '[role=radio]');
		click('2× +$5', '[role=radio]');
		click('6.5×', '[role=radio]');
		click('2 Intel vCPU · 8 GB', 'button');
		expect(seen).toEqual(['region:blr1', 'tab:CPU-Optimized', 'option:', 'plan:gd-2vcpu-8gb', 'plan:g-2vcpu-8gb']);
		expect(el.querySelector('a.plist')).toBeNull();
	});

	it('shows what each plan fits, plural counts, and no limit row when every plan can be made', () => {
		const { el } = phone(view('s-2vcpu-4gb', BASIC_AT));
		expect(el.textContent).toContain('6 plans · SSD · shared CPU');
		expect(el.textContent).toContain('console · recommended');
		expect(el.querySelector('a.plist')?.textContent).toContain('1 bigger plan above your limit');
		expect(el.querySelector('a.plist')?.getAttribute('href')).toBe('https://cloud.digitalocean.com/limits');
		const amd = phone(view('s-1vcpu-1gb-amd', { ...BASIC_AT, option: 'amd' }));
		expect(amd.el.querySelector('a.plist')).toBeNull();
	});

	it('draws a family with nothing to make here as the kit’s empty state, with the way back', () => {
		const { el, seen, click } = phone(view('s-2vcpu-4gb', openAt(pc, 'sgp1', 'Storage-Optimized').at));
		expect(el.querySelector('.empty h3')?.textContent).toContain('No Storage-Optimized plan here');
		expect(el.querySelector('.empty p')?.textContent?.replace(/\s+/g, ' ')).toContain(
			'None of its one plans can be made with this account in SGP1.',
		);
		click('Back to Basic');
		expect(seen).toEqual(['tab:Basic']);
	});

	it('goes back to nothing when a view has no tabs', () => {
		const empty = { ...view('x', BASIC_AT), tabs: [], none: true, rows: [] };
		const { el } = phone(empty);
		expect(el.textContent).toContain('Back to');
	});
});

describe('Create droplet › a card', () => {
	it('draws the read beside the title on a laptop, and the phone’s heading over a card', () => {
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(DoCard);
		f.componentRef.setInput('title', 'Choose an image');
		f.componentRef.setInput('small', 'GET /v2/images');
		f.detectChanges();
		const el = f.nativeElement as HTMLElement;
		expect(el.querySelector('.card .ch small')?.textContent).toBe('GET /v2/images');
		f.componentRef.setInput('small', '');
		f.detectChanges();
		expect(el.querySelector('.ch small')).toBeNull();
		TestBed.inject(Viewport).phone.set(true);
		f.detectChanges();
		expect(el.querySelector('.pgh')?.textContent).toBe('Choose an image');
		expect(el.querySelector('.pcard')).not.toBeNull();
		TestBed.inject(Viewport).phone.set(false);
	});
});
