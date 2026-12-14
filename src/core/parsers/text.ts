/**
 * Small, dependency-free helpers for scanning source code. They are tolerant:
 * DTO files are usually simple, and when something is not understood the
 * parsers skip it rather than fail.
 */

export interface StripOptions {
  /** Line comment markers, e.g. ['//'] or ['#']. */
  line: string[];
  /** C-style block comments. */
  block: boolean;
  /** Python/Kotlin triple-quoted strings. */
  triple?: boolean;
  /** Treat `...` as a string (TS template literals, Go raw strings). */
  backtick?: boolean;
}

/** Replaces comments with spaces, keeping offsets and line numbers intact. */
export function stripComments(src: string, opts: StripOptions): string {
  const out = src.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (opts.block && c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const e = end < 0 ? n : end + 2;
      blank(i, e);
      i = e;
      continue;
    }
    if (opts.line.some((l) => src.startsWith(l, i))) {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      blank(i, e);
      i = e;
      continue;
    }
    if (opts.triple && (src.startsWith('"""', i) || src.startsWith("'''", i))) {
      const q = src.slice(i, i + 3);
      const end = src.indexOf(q, i + 3);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (c === '"' || c === "'" || (opts.backtick && c === '`')) {
      i = skipString(src, i);
      continue;
    }
    i++;
  }
  return out.join('');
}

/** Given the index of an opening quote, returns the index just after the closing one. */
export function skipString(src: string, i: number): number {
  const q = src[i];
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\\' && q !== '`') {
      j += 2;
      continue;
    }
    if (ch === q) return j + 1;
    if (ch === '\n' && q !== '`') return j;
    j++;
  }
  return j;
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/**
 * Index of the bracket closing the one at `open` (one of `( [ {`; `<` only
 * when explicitly asked). Strings are skipped. Returns src.length if unbalanced.
 */
export function findClose(src: string, open: number, backtick = true): number {
  const o = src[open];
  const c = PAIRS[o];
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || (backtick && ch === '`')) {
      i = skipString(src, i) - 1;
      continue;
    }
    if (ch === o) depth++;
    else if (ch === c) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return src.length;
}

/** Splits on `sep` only at bracket depth 0 (counting `<>` too), ignoring strings. */
export function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipString(s, i) - 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '>') {
      const prev = s[i - 1];
      if (prev !== '=' && prev !== '-') depth--;
    } else if (depth === 0 && s.startsWith(sep, i)) {
      parts.push(s.slice(last, i));
      last = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(s.slice(last));
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/** Index of the first `ch` at depth 0, or -1. */
export function indexOfTopLevel(s: string, ch: string, from = 0): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(s, i) - 1;
      continue;
    }
    if (depth === 0 && s.startsWith(ch, i)) {
      // `=` must not be part of ==, =>, <=, >=, !=
      if (ch === '=' && (s[i + 1] === '=' || s[i + 1] === '>' || '<>!='.includes(s[i - 1] ?? ''))) {
        continue;
      }
      return i;
    }
    if (c === '(' || c === '[' || c === '{' || c === '<') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === '>' && s[i - 1] !== '=' && s[i - 1] !== '-') depth--;
  }
  return -1;
}

export function lineAt(src: string, index: number): number {
  let line = 0;
  for (let i = 0; i < index && i < src.length; i++) if (src[i] === '\n') line++;
  return line;
}

/** Precomputes line starts so offset→line lookups are cheap in big files. */
export function lineIndex(src: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
}

export interface Chunk {
  /** Text accumulated before the terminator or block. */
  text: string;
  /** Offset (within the scanned string) of the first non-blank char of `text`. */
  start: number;
  /** Inner text of a `{...}` block that ended this chunk, if any. */
  block?: string;
  blockStart?: number;
}

export interface ChunkOptions {
  newlineTerminates?: boolean;
  commaTerminates?: boolean;
  /** Track `<>` depth (TypeScript generics). */
  angles?: boolean;
}

/**
 * Splits a class/struct body into top-level "statements". A `{...}` block at
 * depth 0 ends the current chunk and is attached to it (methods, nested
 * types, C# property accessors, inline object types...).
 */
export function topLevelChunks(body: string, opts: ChunkOptions = {}): Chunk[] {
  const chunks: Chunk[] = [];
  let depth = 0;
  let angle = 0;
  let acc = '';
  let accStart = -1;
  const push = (extra?: { block: string; blockStart: number }) => {
    const text = acc.trim();
    if (text || extra) chunks.push({ text, start: accStart < 0 ? 0 : accStart, ...extra });
    acc = '';
    accStart = -1;
  };
  const add = (s: string, at: number) => {
    if (accStart < 0 && s.trim()) accStart = at;
    acc += s;
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const e = skipString(body, i);
      add(body.slice(i, e), i);
      i = e - 1;
      continue;
    }
    const atTop = depth === 0 && angle === 0;
    if (ch === '{' && depth === 0) {
      const close = findClose(body, i);
      push({ block: body.slice(i + 1, close), blockStart: i + 1 });
      angle = 0;
      i = close;
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (opts.angles && ch === '<') angle++;
    else if (opts.angles && ch === '>' && body[i - 1] !== '=') angle = Math.max(0, angle - 1);

    if (atTop && (ch === ';' || (opts.commaTerminates && ch === ','))) {
      push();
      continue;
    }
    if (atTop && ch === '\n' && opts.newlineTerminates) {
      const t = acc.trimEnd();
      const next = body.slice(i + 1).match(/^\s*(\S)/)?.[1] ?? '';
      const continues = /[:=|&,(<?.]$/.test(t) || /^[|&.?:=]/.test(next) || t.endsWith('=>');
      if (!continues) {
        push();
        continue;
      }
    }
    add(ch, i);
  }
  push();
  return chunks.filter((c) => c.text || c.block !== undefined);
}

export interface Annotation {
  /** Simple name, without package qualifier or Kotlin use-site target. */
  name: string;
  /** Positional args as '0','1'...; named args by name. Object-literal args are flattened. */
  args: Record<string, string>;
}

/**
 * Reads leading `@Annotation(args)` / `@field:Annotation` / C# `[Attr(args)]`
 * from `text`. Returns them plus the remaining text.
 */
export function takeAnnotations(text: string): { annotations: Annotation[]; rest: string } {
  const annotations: Annotation[] = [];
  let s = text.trimStart();
  for (;;) {
    let m = s.match(/^@(?:(?:field|get|set|param|property|setparam|delegate|file):)?([\w.]+)\s*/);
    if (m) {
      let name = m[1];
      name = name.slice(name.lastIndexOf('.') + 1);
      s = s.slice(m[0].length);
      let args: Record<string, string> = {};
      if (s.startsWith('(')) {
        const close = findClose(s, 0);
        args = parseArgs(s.slice(1, close));
        s = s.slice(close + 1).trimStart();
      }
      annotations.push({ name, args });
      continue;
    }
    // C# attributes: [Required, StringLength(50)] (also with "property:" target)
    m = s.match(/^\[\s*(?:(?:property|field|param|return):\s*)?(?=[A-Za-z_])/);
    if (m) {
      const close = findClose(s, 0);
      const inner = s.slice(m[0].length, close);
      for (const part of splitTopLevel(inner, ',')) {
        const pm = part.match(/^([\w.]+)\s*(\(([\s\S]*)\))?$/);
        if (!pm) continue;
        let name = pm[1];
        name = name.slice(name.lastIndexOf('.') + 1).replace(/Attribute$/, '');
        annotations.push({ name, args: pm[3] !== undefined ? parseArgs(pm[3]) : {} });
      }
      s = s.slice(close + 1).trimStart();
      continue;
    }
    break;
  }
  return { annotations, rest: s };
}

/** Parses `a, b, key = c, key2: d` and flattens `{ k: v }` object literals. */
export function parseArgs(argStr: string): Record<string, string> {
  const args: Record<string, string> = {};
  let pos = 0;
  for (const part of splitTopLevel(argStr, ',')) {
    if (part.startsWith('{') && part.endsWith('}') && /^\{\s*[\w'"]+\s*:/.test(part)) {
      Object.assign(args, parseObjectLiteral(part.slice(1, -1)));
      continue;
    }
    const m = part.match(/^([A-Za-z_]\w*)\s*=(?![=>])\s*([\s\S]*)$/);
    if (m) args[m[1]] = m[2].trim();
    else args[String(pos++)] = part;
  }
  return args;
}

function parseObjectLiteral(inner: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of splitTopLevel(inner, ',')) {
    const idx = indexOfTopLevel(part, ':');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim().replace(/^['"]|['"]$/g, '')] = part.slice(idx + 1).trim();
  }
  return out;
}

/**
 * Converts a literal source expression to a JS value: strings (incl. Python
 * r"" and C# @""), numbers (with L/f/d/m suffixes), booleans, null, arrays
 * (`{a, b}`, `[a, b]`, `listOf(a)`, `arrayOf(a)`), TS regex literals.
 * Anything else is returned as `undefined`.
 */
export function parseLiteral(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (!v) return undefined;
  let m = v.match(/^([rRbBuUfF]{0,2}|@|\$)(["'`])([\s\S]*)\2$/);
  if (m && !v.startsWith('"""') && !v.startsWith("'''")) {
    const isRaw = /r/i.test(m[1]) || m[1] === '@';
    return isRaw ? m[3] : unescape(m[3]);
  }
  m = v.match(/^("""|''')([\s\S]*)\1$/);
  if (m) return m[2];
  m = v.match(/^\/(.+)\/[dgimsuy]*$/);
  if (m) return m[1];
  if (/^[-+]?(\d[\d_]*)?\.?\d[\d_]*([eE][-+]?\d+)?[lLfFdDmM]?$/.test(v)) {
    const n = Number(v.replace(/[_lLfFdDmM]$/g, '').replace(/_/g, ''));
    if (!Number.isNaN(n)) return n;
  }
  if (/^(true|True)$/.test(v)) return true;
  if (/^(false|False)$/.test(v)) return false;
  if (/^(null|None|nil|undefined)$/.test(v)) return null;
  m = v.match(/^(?:\{([\s\S]*)\}|\[([\s\S]*)\]|(?:listOf|setOf|arrayOf|List\.of|Set\.of|Arrays\.asList)\(([\s\S]*)\))$/);
  if (m) {
    const inner = m[1] ?? m[2] ?? m[3] ?? '';
    return splitTopLevel(inner, ',').map((x) => parseLiteral(x));
  }
  return undefined;
}

function unescape(s: string): string {
  return s.replace(/\\(.)/g, (_, c: string) => {
    switch (c) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '"':
      case "'":
      case '\\':
      case '`':
        return c;
      default:
        // keep unknown escapes (regex-y content like \d written as "\\d" in Java is already handled above)
        return '\\' + c;
    }
  });
}

export function num(raw: string | undefined): number | undefined {
  const v = parseLiteral(raw);
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) return Number(v);
  return undefined;
}

export function str(raw: string | undefined): string | undefined {
  const v = parseLiteral(raw);
  return typeof v === 'string' ? v : undefined;
}

/** Identifiers referenced in an expression like `Status.class`, `() => Address`, `typeof Foo`. */
export function identOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/([A-Za-z_$][\w$]*)(?:\.class|::class(?:\.java)?)?\s*\)?\s*$/);
  return m?.[1];
}
