import { describe, expect, it } from 'vitest';

import { OpsCertificate, OpsLockKind, OpsLockName } from '../src/ops';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const PEM = b64('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
const KEY = b64('-----BEGIN EC PRIVATE KEY-----\nMHcC\n-----END EC PRIVATE KEY-----\n');

describe('the shared public certificate (F-CERT-ONCE)', () => {
	it('takes a certificate and a private key in base64, of any private key type', () => {
		expect(OpsCertificate.parse({ pem: PEM, key: KEY })).toEqual({ pem: PEM, key: KEY });
		expect(OpsCertificate.safeParse({ pem: PEM, key: b64('-----BEGIN PRIVATE KEY-----\nx\n') }).success).toBe(true);
	});

	it('refuses the files swapped, text that is not base64, base64 that will not decode, and a file too large', () => {
		expect(OpsCertificate.safeParse({ pem: KEY, key: PEM }).success).toBe(false);
		expect(OpsCertificate.safeParse({ pem: 'not base64!', key: KEY }).success).toBe(false);
		expect(OpsCertificate.safeParse({ pem: 'abcde', key: KEY }).success).toBe(false);
		expect(OpsCertificate.safeParse({ pem: 'A'.repeat(32_769), key: KEY }).success).toBe(false);
	});

	it('names the certificate lock and its kind', () => {
		expect(OpsLockName.parse('certificate')).toBe('certificate');
		expect(OpsLockKind.parse('certificate')).toBe('certificate');
	});
});
