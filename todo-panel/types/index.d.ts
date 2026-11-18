declare module 'claude-code' {
  interface PluginState {
    'todo-panel': { plan: Shaped<Plan>; history: Shaped<Plan[]>; editsSinceUpdate: Shaped<number>; gate: Shaped<boolean> }
  }
}
export type Status = 'pending' | 'in_progress' | 'done' | 'dropped'
export type Plan = { goal: string; steps: { text: string; status: Status }[] }
