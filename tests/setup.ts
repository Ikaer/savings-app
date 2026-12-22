/**
 * Must stay the first import of every test file: `lib/savings.ts` captures DATA_PATH in module-level
 * consts, so the throwaway directory has to be in place before it is evaluated. Never points at real
 * data: whatever DATA_PATH the shell carries is overwritten.
 *
 * All amounts in tests/ are made up. Expected values are worked out by hand (see the comments) or by
 * the independent helpers below, never by calling the code under test.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock } from 'node:test';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'savings-test-'));
process.env.DATA_PATH = path.join(dataDir, 'data');
process.env.LOGS_PATH = path.join(dataDir, 'logs');
process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));

console.log = () => {};
console.warn = () => {};
console.error = () => {};

export function dataFile(...segments: string[]): string {
    return path.join(process.env.DATA_PATH as string, ...segments);
}

/** Empty the store between tests. */
export function resetData(): void {
    fs.rmSync(dataFile(), { recursive: true, force: true });
    fs.mkdirSync(dataFile(), { recursive: true });
}

/** Freeze "today" at noon UTC on the given day. */
export function freeze(day: string): void {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: Date.parse(`${day}T12:00:00Z`) });
}
