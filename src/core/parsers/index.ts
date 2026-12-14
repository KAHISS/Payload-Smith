import { Language, ParseResult } from '../model';
import { parseCSharp } from './csharp';
import { parseGo } from './go';
import { parseJava, parseKotlin } from './jvm';
import { parsePython } from './python';
import { parseTypeScript } from './typescript';

const PARSERS: Record<Language, (src: string) => ParseResult> = {
  java: parseJava,
  kotlin: parseKotlin,
  python: parsePython,
  typescript: parseTypeScript,
  csharp: parseCSharp,
  go: parseGo,
};

export function parseSource(language: Language, src: string): ParseResult {
  return PARSERS[language](src);
}

const BY_ID: Record<string, Language> = {
  java: 'java',
  kotlin: 'kotlin',
  python: 'python',
  typescript: 'typescript',
  typescriptreact: 'typescript',
  csharp: 'csharp',
  go: 'go',
};

const BY_EXT: Record<string, Language> = {
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  py: 'python',
  pyi: 'python',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  cs: 'csharp',
  go: 'go',
};

export function detectLanguage(languageId: string, fileName: string): Language | undefined {
  return BY_ID[languageId] ?? BY_EXT[fileName.split('.').pop()?.toLowerCase() ?? ''];
}

export const SUPPORTED_LANGUAGE_IDS = Object.keys(BY_ID);
export const SUPPORTED_EXTENSIONS = Object.keys(BY_EXT);

/** File globs searched when resolving a type that lives in another file. */
export const LANGUAGE_GLOBS: Record<Language, string> = {
  java: '**/*.{java,kt}',
  kotlin: '**/*.{kt,java}',
  python: '**/*.{py,pyi}',
  typescript: '**/*.{ts,tsx,mts,cts}',
  csharp: '**/*.cs',
  go: '**/*.go',
};

/** Regexes that find type declarations, used to index the workspace cheaply. */
export const DECLARATION_PATTERNS: Record<Language, RegExp> = {
  java: /\b(?:class|record|enum|interface)\s+([A-Za-z_]\w*)/g,
  kotlin: /\b(?:class|enum\s+class|interface|typealias)\s+([A-Za-z_]\w*)/g,
  python: /^[ \t]*(?:class\s+([A-Za-z_]\w*)|([A-Z]\w*)\s*(?::\s*TypeAlias\s*)?=\s*(?:Literal|Union|Annotated)\[)/gm,
  typescript: /\b(?:interface|class|enum|type)\s+([A-Za-z_$][\w$]*)/g,
  csharp: /\b(?:class|record|struct|enum|interface)\s+([A-Za-z_]\w*)/g,
  go: /\btype\s+([A-Za-z_]\w*)\s/g,
};
