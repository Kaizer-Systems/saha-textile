/**
 * India's day and clock for the scripts of this folder, whatever the clock of the computer they run on (a Mac abroad, a
 * GitHub runner in UTC). The same rule as `@saha-textile/core-domain/days`, which needs a build first; the test beside
 * this file holds the two together.
 */
export const INDIA_TIME_ZONE = 'Asia/Kolkata';

const AHEAD_MS = 330 * 60_000;

/** @param {Date | string | number} at */
const written = (at) => new Date(new Date(at).getTime() + AHEAD_MS).toISOString();

/** The day in India at a moment (now by default), as `2026-12-07`. @param {Date | string | number} [at] */
export const indiaDay = (at = new Date()) => written(at).slice(0, 10);

/** India's clock at a moment (now by default), to the second: `09:30:05`. @param {Date | string | number} [at] */
export const indiaClock = (at = new Date()) => written(at).slice(11, 19);
