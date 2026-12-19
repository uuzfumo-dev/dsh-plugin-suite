// Host primitives reach the browser bundle through the module loader's
// `require`, never bundled; only these two are used.
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  export const ReferenceChip: (props: { appearance: string; label: string; title?: string }) => any
  export const UserTextRun: (props: { text: string }) => any
}
