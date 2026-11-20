// Compile Ink (.ink) source to the JSON the inkjs runtime plays. Node-side only (Vite plugin, MCP server):
// the game ships the runtime alone. Files are read through `load`, so this module has no Node imports.

import { Compiler, CompilerOptions } from 'inkjs/full';

export interface InkCompileResult {
  /** Compiled story JSON, or null when there are errors. */
  json: string | null;
  errors: string[];
  warnings: string[];
  /** Every file read (the entry plus INCLUDEs), for watching. */
  files: string[];
}

/**
 * @param entry   path of the main .ink file (INCLUDE paths resolve relative to its folder)
 * @param load    reads a file's text
 * @param join    joins the entry's folder and an INCLUDE name (e.g. path.join)
 */
export function compileInk(entry: string, load: (file: string) => string, join: (dir: string, name: string) => string): InkCompileResult {
  const dir = entry.replace(/[\\/][^\\/]*$/, '');
  const errors: string[] = [];
  const warnings: string[] = [];
  const files = [entry];
  const fileHandler = {
    ResolveInkFilename: (name: string) => join(dir, name),
    LoadInkFileContents: (file: string) => {
      files.push(file);
      return load(file);
    },
  };
  // ErrorType: 0 = author note, 1 = warning, 2 = error
  const onError = (message: string, type: number) => (type === 2 ? errors : warnings).push(message);
  const options = new CompilerOptions(entry, [], false, onError as never, fileHandler as never);
  let json: string | null = null;
  try {
    const story = new Compiler(load(entry), options).Compile();
    if (!errors.length && story) json = story.ToJson() ?? null;
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  return { json: errors.length ? null : json, errors, warnings, files: [...new Set(files)] };
}
