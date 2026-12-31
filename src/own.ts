// KAUTION's own folder and settings.
import { homedir } from 'node:os';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;
export type Setting = 'DB' | 'PORT' | 'SAMPLE' | 'STILL';
export const own = (env: Env, name: Setting): string | undefined => env[`KAUTION_${name}`] || undefined; // set to nothing is not set
// The demo and the tests: real processes, the sign-in list and notifications are left alone
export const isDemo = (env: Env = process.env) => own(env, 'SAMPLE') === '0';
export const usualFile = (home = homedir()) => join(home, '.kaution', 'audit.db');
export const dataFile = (env: Env = process.env, home = homedir()) => own(env, 'DB') ?? usualFile(home);
