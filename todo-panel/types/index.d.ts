declare module 'claude-code' {
  interface PluginState {
    'todo-panel': { plan: Shaped<Plan>; history: Shaped<Plan[]>; editsSinceUpdate: Shaped<number>; gate: Shaped<boolean> }
  }
}
export type Status = 'pending' | 'in_progress' | 'done' | 'dropped' | 'waiting'
// id, sub and closed are optional: absent on plans saved by older versions
export type Step = { text: string; status: Status; id?: string; sub?: Plan }
export type Plan = { goal: string; steps: Step[]; closed?: true }
