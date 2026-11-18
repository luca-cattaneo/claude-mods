declare module 'claude-code' {
  interface PluginState {
    'model-switch': { model: string; effort: string; advisor: string; auto: string; pickModel: string; pickEffort: string; defaultModel: string; agents: Record<string, AgentRow>; agentPicks: Record<string, AgentPick> }
  }
}
export type AgentRow = { model: string; effort: string }
export type AgentPick = { model?: string; effort?: string }
export type _ = never
