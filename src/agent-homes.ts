// The folder an agent keeps its things in, where that depends on the system or on a variable. Asked by its log reader and by the
// table of settings and skills (surfaces.ts) alike, so an agent whose sessions are read has its connectors found too.
import { join } from 'node:path';

type Where = { home: string; os: NodeJS.Platform; env: Record<string, string | undefined> };
const env = (w: Where, name: string): string | undefined => w.env[name]?.trim() || undefined;

export const kiroHome = (w: Where): string => env(w, 'KIRO_HOME') ?? join(w.home, '.kiro');
export const kimiHome = (w: Where): string => env(w, 'KIMI_SHARE_DIR') ?? join(w.home, '.kimi');
export const factoryHome = (w: Where): string => env(w, 'FACTORY_DIR') ?? join(w.home, '.factory');
export function hermesHome(w: Where): string {
  const own = env(w, 'HERMES_HOME');
  if (own) return own;
  if (w.os !== 'win32') return join(w.home, '.hermes');
  return join(env(w, 'LOCALAPPDATA') ?? join(w.home, 'AppData', 'Local'), 'hermes');
}
