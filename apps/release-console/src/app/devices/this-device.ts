import { Injectable, Injector, computed, inject, signal } from '@angular/core';

import {
	type DeviceGuess,
	createPasskey,
	getPasskey,
	guessDevice,
	hasPlatformPasskey,
	proofWords,
} from './passkey-browser';
import { ConsoleApi } from '../data/console-api';

import type { CreationTicket, Device, DevicesView, RequestTicket } from '@saha-textile/release-console-contracts';

const KEY = 'release-console-device';

/** What this browser remembers about itself: its device id, whether it has a passkey, and its word for it. */
export interface KnownDevice {
	id: string;
	passkey: boolean;
	word: string;
}

function readKnown(): KnownDevice | null {
	try {
		const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
		const k = raw as Partial<KnownDevice> | null;
		return k && typeof k.id === 'string' && typeof k.passkey === 'boolean' && typeof k.word === 'string'
			? { id: k.id, passkey: k.passkey, word: k.word }
			: null;
	} catch {
		return null;
	}
}

/**
 * This device (Servers Anywhere brief D4): which listed device it is, kept in this browser's own storage (an id,
 * nothing secret), and its passkey ceremonies. Each ceremony's options are fetched before the tap that uses them,
 * because Safari lets a page ask for Face ID only straight from a tap.
 */
@Injectable({ providedIn: 'root' })
export class ThisDevice {
	// The API is reached only when a ceremony runs, so the PIN boxes can ask about this device anywhere.
	private readonly injector = inject(Injector);
	private readonly known = signal<KnownDevice | null>(readKnown());
	readonly id = computed(() => this.known()?.id ?? null);
	/** This device signs in and approves changes with its own passkey. */
	readonly hasPasskey = computed(() => !!this.known()?.passkey);
	/** "Face ID", "Touch ID", "Windows Hello", "Fingerprint" or "Passkey". */
	readonly word = computed(() => this.known()?.word ?? this.guess().word);

	private get api(): ConsoleApi {
		return this.injector.get(ConsoleApi);
	}

	remember(next: KnownDevice | null): void {
		this.known.set(next);
		try {
			if (next) localStorage.setItem(KEY, JSON.stringify(next));
			else localStorage.removeItem(KEY);
		} catch {
			/* storage blocked: known until the page reloads */
		}
	}

	/** This device as the browser describes it. */
	guess(): DeviceGuess {
		const nav = navigator as Navigator & { standalone?: boolean };
		const installed = !!nav.standalone || !!globalThis.matchMedia?.('(display-mode: standalone)').matches;
		return guessDevice(nav.userAgent, installed, nav.maxTouchPoints);
	}

	/** Keeps what this browser remembers in step with the list: a removed device forgets itself. */
	sync(view: DevicesView): void {
		const k = this.known();
		if (!k) return;
		const listed = view.devices.find((d) => d.id === k.id);
		if (!listed) this.remember(null);
		else if (listed.passkey !== k.passkey) this.remember({ ...k, passkey: listed.passkey });
	}

	/** A device that signed in with the PIN says which it is, so its row shows it in use. Best effort. */
	async seen(): Promise<void> {
		const id = this.id();
		if (id) await this.api.deviceSeen(id).catch(() => undefined);
	}

	/** The lock screen's passkey request, fetched while the page waits for the tap. */
	signInTicket(): Promise<RequestTicket> {
		return this.api.signInOptions(this.id());
	}

	/** Signs in with this device's passkey: answers the new session. */
	async signIn(ticket: RequestTicket): Promise<string> {
		const answer = await this.api.passkeySignIn(ticket.ticket, await getPasskey(ticket.options));
		if (answer.device !== this.id()) this.remember({ id: answer.device, passkey: true, word: this.word() });
		return answer.session;
	}

	/** A device check's passkey request, fetched while the dialog waits for the tap. */
	checkTicket(): Promise<RequestTicket> {
		return this.api.checkOptions(this.id() as string);
	}

	/** The device check: this device's passkey signs, and the console gives a one-time code for the change. */
	async check(ticket: RequestTicket): Promise<string> {
		return this.api.passkeyCheck(ticket.ticket, await getPasskey(ticket.options));
	}

	/** A request for this device's new passkey, or null when the device has no way to check you itself. */
	async addTicket(name: string): Promise<CreationTicket | null> {
		return (await hasPlatformPasskey()) ? this.api.addDeviceOptions(name) : null;
	}

	/** Adds this device: with a new passkey when it can make one, else as a device that uses the PIN. */
	async add(name: string, pin: string, ticket: CreationTicket | null): Promise<Device> {
		const guess = this.guess();
		const passkey = ticket ? { ticket: ticket.ticket, credential: await createPasskey(ticket.options) } : null;
		const device = await this.api.addDevice({
			name,
			proof: proofWords(guess, !!passkey),
			platform: guess.platform,
			pin,
			passkey,
		});
		this.remember({ id: device.id, passkey: device.passkey, word: guess.word });
		return device;
	}
}
