// How long each step of a start took, for `kaution start --times`: names of steps and milliseconds, nothing of what was read.
export type Step = [name: string, ms: number];
let steps: Step[] = [];
export function step<T>(name: string, work: () => T): T {
  const t = performance.now(); try { return work(); } finally { steps.push([name, Math.round(performance.now() - t)]); }
}
export const taken = (): Step[] => { const l = steps; steps = []; return l; };
