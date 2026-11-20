// `import story from '….ink'`: compiled Ink story JSON (packages/editor/src/ink-plugin.ts).
declare module '*.ink' {
  const story: Record<string, unknown>;
  export default story;
}
