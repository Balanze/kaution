// The "!" of the title, blinking while the dashboard runs. Most terminals do it themselves when asked (logo() in term.ts). The
// ones inside editors and apps often don't, so there the "!" is drawn on and off in place: up from the cursor and back, touching
// nothing else. That needs to know how far up it is, so everything printed since is counted, and once it has scrolled away it stops.
import { own } from './own.ts';
import { clean, len, LOGO_AT, LOGO_ROWS } from './term.ts';

type Out = { rows?: number; columns?: number; write: (...a: any[]) => boolean };
// Not in a plain console window: selecting text there holds up whatever writes, and the dashboard would wait with it. On a Mac or
// Linux, a key typed meanwhile moves the cursor unseen.
export const drawsBlink = (env: Record<string, string | undefined> = process.env, os: NodeJS.Platform = process.platform) => os === 'win32' && !!env.TERM_PROGRAM && !env.WT_SESSION && !still(env);
export const still = (env: Record<string, string | undefined> = process.env) => own(env, 'STILL') === '1';

// Call right after the title and one empty line were printed. Returns what stops it, with the "!" left showing
export function blink(out: Out = process.stdout as any, err: Out = process.stderr as any, every = 600): () => void {
  const real = out.write.bind(out), realErr = err.write.bind(err); let down = LOGO_ROWS.length + 1, col = 0, widest = 0, on = true, over = false; const began = out.columns ?? 80;
  const count = (s: unknown) => String(s).split('\n').forEach((l, i) => {
    if (i) { down++; col = 0; }
    const at = l.lastIndexOf('\r'), w = (at >= 0 ? 0 : col) + len(clean(l.slice(at + 1))), wide = out.columns || 80;
    if (w > wide) down += Math.ceil(w / wide) - 1;
    widest = Math.max(widest, w); col = w > wide ? w % wide || wide : w;
  });
  const moved = () => { const now = out.columns ?? 80; return now !== began && widest > Math.min(now, began); }; // the window was resized and lines wrap in other places
  const draw = (show: boolean) => { if (down >= (out.rows ?? 0) || moved()) return false;
    real(`\x1b7${LOGO_ROWS.map((r, i) => `\x1b[${i ? 1 : down}${i ? 'B' : 'A'}\x1b[${LOGO_AT + 1}G${show ? `\x1b[91m${r[1]}\x1b[0m` : ' '.repeat(r[1].length)}`).join('')}\x1b8`); on = show; return true; };
  const stop = () => { if (over) return; over = true; clearInterval(timer); if (!on) draw(true); out.write = real; err.write = realErr; };
  // shown again before anything else is printed, so it can't scroll away while it is off
  const watch = (w: typeof real) => (...a: any[]) => { if (!on) draw(true); count(a[0]); return w(...a); };
  out.write = watch(real); err.write = watch(realErr);
  const timer = setInterval(() => { if (!draw(!on)) stop(); }, every); timer.unref();
  return stop;
}
