import type { LockService } from '../lock/lock.service.js';

/** The person the tests sign in as. */
export const ASHA = { name: 'Asha Sen', email: 'asha@example.com', login: 'asha' };
export const ROHAN = { name: 'Rohan Das', email: 'rohan@example.com', login: 'rohan' };

/** A console set up by Asha: its first PIN chosen and her name given. Answers her open session. */
export function setUpBy(lock: LockService, pin: string, person = ASHA): string {
	const session = lock.setup(pin);
	lock.nameFirst(session, person);
	return session;
}

/** Another session of a person the console knows, with their PIN. */
export const signIn = (lock: LockService, pin: string, person = ASHA): string =>
	lock.unlock({ account: lock.find(person.login)?.account.id as string, pin });

/** The smallest JPEG that says it is this size: an application segment, then a frame header, and the two end marks. */
export function jpegOf(width: number, height: number, marker = 0xc0): Buffer {
	const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]);
	const frame = Buffer.from([0xff, marker, 0x00, 0x0b, 0x08, 0, 0, 0, 0, 0x01, 0x01, 0x11, 0x00]);
	frame.writeUInt16BE(height, 5);
	frame.writeUInt16BE(width, 7);
	return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, frame, Buffer.from([0xff, 0xd9])]);
}
