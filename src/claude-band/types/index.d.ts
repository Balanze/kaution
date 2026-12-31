export type Tone = 'red' | 'yellow' | 'green' | 'dim'
export type Part = { text: string; tone?: Tone }
export type Shown = { parts: Part[]; failed: boolean }

declare module 'claude-code' {
  interface PluginState {
    'kaution-band': { shown: Shown | null }
  }
}
