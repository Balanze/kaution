// Runs a repeated job one at a time, and speaks up only when it matters: a run that was too slow is skipped quietly
// (a busy computer, or a database another KAUTION is writing), and anything that keeps failing is said once, until it works again.
const SLOW = 5; // slow runs in a row before it is worth saying

export function steady(name: string, job: () => Promise<unknown>, say: (text: string) => void = console.error): () => Promise<void> {
  let running = false, slow = 0, told = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await job();
      slow = 0; told = false;
    } catch (e: any) {
      const busy = /database is (locked|busy)/.test(e?.message ?? ''), late = busy || e?.killed === true; // execFile stopped it at its time limit
      slow = late ? slow + 1 : 0;
      if (!told && (!late || slow >= SLOW)) {
        told = true;
        const why = String(e?.stderr || e?.message || e).trim().split(/\r?\n/)[0];
        say(late ? `${name}: ${busy ? 'KAUTION\'s database is busy' : 'this computer is answering too slowly'}, so there is a gap in the readings. Still trying.` : `${name}: ${why}`);
      }
    } finally { running = false; }
  };
}
