---
title: Devices, passkeys and the device check
description: How each device proves whose it is, how a passkey is added, how another device joins by QR code, how the device check approves a change, and the routes behind them.
status: implemented
audience: [operator, backend, frontend]
last_verified: '2027-01-02'
search_keywords: release console devices passkey webauthn face id touch id windows hello pin device join qr code device check one-time code remove device zero trust cloudflare passkey phone passkey bluetooth
source_of_truth:
    - apps/release-console-api/src/devices
    - apps/release-console-api/src/lock/lock.service.ts
    - apps/release-console/src/app/devices
    - apps/release-console/src/app/shared/pin-boxes.ts
    - apps/release-console/src/app/pages/lock-page.ts
    - packages/release-console-contracts/src/devices.ts
    - packages/release-console-contracts/src/device-check.ts
---

# Devices, passkeys and the device check

Each person who signs in to the Release Console can have several devices: a Mac, a phone, a tablet, a Windows PC. Each device belongs to one account. It is listed in the console and proves whose it is in one of two ways, with its own passkey or with that person's PIN. This page describes the device list, how a device is added, and the check every change runs.

## Concepts

| Term           | Meaning                                                                                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device         | One browser or installed app on one machine, at one address of the console. A browser used at both the console's own page and its public address shows as two devices                               |
| Passkey device | A device with its own passkey for the console: Face ID, Touch ID, Windows Hello, a fingerprint or the screen lock                                                                                   |
| PIN device     | A device that offers websites no passkey. It signs in and confirms with its person's PIN                                                                                                            |
| Device check   | The proof a change asks for: the device's passkey, or your PIN                                                                                                                                      |
| One-time code  | What a passkey check turns into. The console exchanges the passkey's signature for a code tied to the session and valid for 2 minutes, which the change sends where it would otherwise send the PIN |

The console keeps only each passkey's public key and its counter. A counter that does not go up is refused, which catches a copied passkey. Each device's passkey has its own user handle, so a passkey synced through iCloud never replaces another device's.

Passkeys work at both the console's own page (`CONSOLE_ORIGIN`) and its public address (`CONSOLE_PUBLIC_URL`). Each passkey belongs to the address it was made at and is offered only there.

WebAuthn signatures (ES256, EdDSA and RS256) are verified with `node:crypto`; the API uses no passkey library.

## The device list

**Console settings › Devices and alerts** lists each device: how it proves whose it is, its push setting and when it was last used. The same page holds the push settings described in [Alerts and push notifications](./alerts-and-push.md).

### Add this device

1. Open **Devices and alerts** on the device.
2. Press **+ Add this device**.
3. Confirm with the PIN.
4. The device makes its own passkey with Face ID, Touch ID, Windows Hello, a fingerprint or the screen lock.

A device that offers websites nothing better is listed as a PIN device. Pressing **+ Add this device** a second time does not list it again.

### Add another device

A signed-in device brings another one in by QR code.

1. On the signed-in device, press **Add another device…** (in the title row; a full-width button on the phone). The dialog shows a QR code and a short code.
2. Scan the QR code with the other device. The code holds a one-time link to the console's public address (`/join?t=…`), or to the page's own address when the console has no public address. A device without a camera opens `/join` at that address and types the short code.
3. On the other device, **Join the console** opens over the sign-in. Name the device. It makes its own passkey at that address; a device that offers websites no face or finger gives your PIN instead and is listed as a PIN device.
4. The signed-in device shows the other device's name and its code. Check that the code matches on both screens.
5. Approve with the signed-in device's own check (its passkey, or the PIN). **Refuse**, or closing the dialog, ends the request and lists nothing.

Approving lists the device under the account that approved it, signs it in (12 hours with a passkey, 15 idle minutes with the PIN), writes `device-added` to the audit and sends a critical push to every other device.

| Rule                 | Value                                                             |
| -------------------- | ----------------------------------------------------------------- |
| Life of a request    | 5 minutes, used once                                              |
| Wrong codes in a row | Ten end every open request                                        |
| Where requests live  | In the API's memory, so restarting the console ends every request |

On the console's server the address is behind Cloudflare Access, so the other device passes Cloudflare's own sign-in first (a code by email the first time, then a Cloudflare passkey). No app is installed and nothing is enrolled.

This adds a device for yourself. To let another person in, make them an account ([Add a person](./running-and-signing-in.md#add-a-person)): their code opens the same `/join` page, where they choose their own PIN.

### Remove a device

Removing a device ends its passkey, its sessions and its push at once, and writes `device-removed` to the audit. Then remove its Cloudflare passkey too, so that it cannot pass Cloudflare's sign-in. The dialog links there: Team & Resources › Users › your name › User identity › Passkeys.

## Signing in with a passkey

The sign-in offers the passkey first (**Sign in with Touch ID** on a computer, **Unlock with Face ID** on a phone), with the email or login ID below it. The passkey already says whose it is, so no ID is needed. A session opened this way lasts 12 hours.

## The device check on a change

Every change asks again, whatever the session.

- **On a device with a passkey**, the change's dialog shows the Face ID or Touch ID tile instead of the PIN boxes, and a good check approves the change at once. **Use the PIN instead** brings the boxes back.
- **On a PIN device**, the dialog shows the six PIN boxes.
- **On a computer without its own passkey** (Linux, or one that offers websites none), the PIN boxes offer **Use a passkey on my phone instead (QR code)** once one of your own phones with a passkey at this address is listed. The browser shows its own QR code. The phone confirms with Face ID or a fingerprint and must be near the computer (Bluetooth). The change then goes ahead by itself. It approves that one change and does not sign the computer in. **Use the PIN instead** brings the boxes back.

A wrong code counts toward the same five-try lock-out of your account as a wrong PIN.

### What takes the device check

| Where                                  | What                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On the Mac and on the console's server | Every change that reaches beyond the console; linking, re-keying and revoking a server's agent (**Show it once** included); a device's push choice; quiet hours; **Show server and container names** |
| On the console's server only           | Project settings: adding or removing a project, linking or unlinking a key, giving a slot its keys, and adding, changing or removing a repository. Each writes a `setting-changed` line to the audit |
| Never                                  | Reading; **Acknowledge** and **Snooze 1 h** on an alert; the sitemap check; the GitHub CLI sign-in, which is approved on GitHub's own page                                                           |

A project setting takes the check on the server because it decides where a later confirmed change lands. One passkey check covers a whole settings save: its code is taken again for 2 minutes, in the same session. On the Mac these settings ask nothing.

### Which device asked

A session records whether a passkey proved its device. A browser signed in with the PIN can say which listed device it is (`POST /api/devices/:id/seen`): that asks the device check, writes a `device-seen` line to the audit and pushes nothing.

Only a device its passkey proved is left out of a "change made" push after a cloud change. The audit marks a device that a PIN browser only named as not proven.

## Routes

| Method | Path                                           | What it does                                                                       | Needs                   |
| ------ | ---------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------- |
| GET    | `/api/devices`                                 | The device list                                                                    | Session                 |
| GET    | `/api/devices/hint/:id`                        | What the sign-in can offer this device, and whose it is                            | Nothing                 |
| POST   | `/api/devices/add-options`, `/api/devices/add` | Makes this device's passkey, or lists it as a PIN device                           | Session and the PIN     |
| POST   | `/api/devices/:id/remove`                      | Removes a device with its passkey, sessions and push                               | Session and the check   |
| POST   | `/api/devices/:id/seen`                        | A PIN browser names the listed device it is                                        | Session and the check   |
| POST   | `/api/devices/passkey/sign-in-options`         | A passkey sign-in's challenge                                                      | Nothing                 |
| POST   | `/api/devices/passkey/sign-in`                 | Signs in with a passkey; answers a session                                         | Nothing                 |
| POST   | `/api/devices/passkey/check-options`           | A change's passkey challenge                                                       | Session                 |
| POST   | `/api/devices/passkey/check`                   | Exchanges the passkey's signature for the one-time code                            | Session                 |
| GET    | `/api/devices/phone-passkey`                   | Whether one of your phones has a passkey at this address                           | Session                 |
| POST   | `/api/devices/passkey/phone-check-options`     | The challenge for a phone's passkey used from a computer                           | Session                 |
| POST   | `/api/devices/passkey/phone-check`             | Exchanges the phone's signature for the one-time code                              | Session                 |
| POST   | `/api/devices/joins`                           | Starts a request to add another device                                             | Session                 |
| GET    | `/api/devices/joins/:id`                       | The request as the asking device follows it                                        | Session                 |
| POST   | `/api/devices/joins/:id/approve`               | Approves the joining device                                                        | Session and the check   |
| POST   | `/api/devices/joins/:id/refuse`                | Refuses it                                                                         | Session                 |
| GET    | `/api/devices/join/:token`                     | The request as the joining device opens it                                         | Nothing (behind Access) |
| POST   | `/api/devices/join/code`                       | Finds a device's request, or an account's joining or reset code, by its typed code | Nothing (behind Access) |
| POST   | `/api/devices/join/:token/options`             | The joining device's passkey challenge                                             | Nothing (behind Access) |
| POST   | `/api/devices/join/:token/made`                | The passkey the joining device made, or its PIN                                    | Nothing (behind Access) |

A passkey request is made for the address of the page it came from. The browser's signed answer has to come from that address, so a page that names another address gets a refusal.

## Related pages

- [Run the Release Console and sign in](./running-and-signing-in.md)
- [Alerts and push notifications](./alerts-and-push.md)
- [The console on its own server](./console-on-its-own-server.md)
