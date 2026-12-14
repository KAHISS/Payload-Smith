import { emptyResult, FieldDef, ParseResult } from '../model';
import {
  buildField,
  isOptionalWrapper,
  isPrimitiveKeyword,
  looksLikeDto,
  mapGenericType,
  namingFromAnnotations,
  parseGenericType,
} from './common';
import {
  Annotation,
  findClose,
  indexOfTopLevel,
  lineIndex,
  splitTopLevel,
  stripComments,
  takeAnnotations,
  topLevelChunks,
} from './text';

/** Text immediately before a declaration keyword: its annotations and modifiers. */
export function headerBefore(code: string, idx: number): string {
  let j = idx - 1;
  while (j >= 0) {
    const ch = code[j];
    if (ch === ')') {
      let depth = 0;
      for (; j >= 0; j--) {
        if (code[j] === ')') depth++;
        else if (code[j] === '(' && --depth === 0) break;
      }
      j--;
      continue;
    }
    if (ch === ';' || ch === '{' || ch === '}') break;
    j--;
  }
  return code.slice(j + 1, idx);
}

/** Line where a declaration really starts, including its annotations/decorators. */
export function declLine(code: string, idx: number, lineOf: (o: number) => number): number {
  const h = headerBefore(code, idx);
  const lead = h.length - h.trimStart().length;
  return lineOf(idx - h.length + lead);
}

function headerAnnotations(code: string, idx: number): { annotations: Annotation[]; modifiers: string } {
  const h = headerBefore(code, idx);
  const anns: Annotation[] = [];
  let rest = h;
  // annotations and modifiers can interleave: "@Data public final @Foo"
  for (let guard = 0; guard < 20; guard++) {
    const r = takeAnnotations(rest);
    anns.push(...r.annotations);
    const m = r.rest.match(/^\s*(\w+)\s+/);
    if (r.annotations.length === 0 && !m) break;
    rest = m && r.annotations.length === 0 ? r.rest.slice(m[0].length) : r.rest;
  }
  return { annotations: anns, modifiers: h.replace(/@[\w.:]+(\([^)]*\))?/g, ' ') };
}

function parseEnums(code: string, re: RegExp, lineOf: (o: number) => number, res: ParseResult) {
  for (const m of code.matchAll(re)) {
    const open = m.index! + m[0].length - 1;
    const close = findClose(code, open);
    const body = code.slice(open + 1, close);
    const semi = indexOfTopLevel(body, ';');
    const constants = semi >= 0 ? body.slice(0, semi) : body;
    const values: string[] = [];
    for (const part of splitTopLevel(constants, ',')) {
      const { rest } = takeAnnotations(part);
      const id = rest.match(/^([A-Za-z_]\w*)/);
      if (id) values.push(id[1]);
    }
    res.enums.push({ name: m[1], values, line: lineOf(m.index!) });
  }
}

/* ------------------------------------------------------------------------ */
/* Java                                                                      */
/* ------------------------------------------------------------------------ */

function javaField(decl: string, anns: Annotation[], typeParams: Set<string>): FieldDef[] {
  const parts = splitTopLevel(decl, ',');
  const first = parts[0]?.match(/^([\s\S]+?)\s+([A-Za-z_$][\w$]*)\s*((?:\[\])*)$/);
  if (!first) return [];
  const typeNode = parseGenericType(first[1] + first[3]);
  const type = mapGenericType(typeNode, typeParams);
  const optional = !isPrimitiveKeyword(typeNode) || isOptionalWrapper(typeNode);
  const names = [first[2], ...parts.slice(1).map((p) => p.match(/^([A-Za-z_$][\w$]*)/)?.[1]).filter((x): x is string => !!x)];
  return names.map((n) => buildField(n, type, anns, optional)).filter((f): f is FieldDef => !!f);
}

function stripJavaModifiers(s: string): { rest: string; mods: Set<string>; anns: Annotation[] } {
  const mods = new Set<string>();
  const anns: Annotation[] = [];
  let rest = s;
  for (;;) {
    const a = takeAnnotations(rest);
    anns.push(...a.annotations);
    rest = a.rest;
    const m = rest.match(/^(public|private|protected|final|transient|volatile|static|abstract|default|synchronized|native|sealed|non-sealed)\s+/);
    if (!m) break;
    mods.add(m[1]);
    rest = rest.slice(m[0].length);
  }
  return { rest, mods, anns };
}

export function parseJava(src: string): ParseResult {
  const code = stripComments(src, { line: ['//'], block: true, triple: true });
  const lineOf = lineIndex(code);
  const res = emptyResult();
  parseEnums(code, /\benum\s+([A-Za-z_]\w*)[^{;]*\{/g, lineOf, res);

  // records: record Name<T>(params) implements X { body }
  for (const m of code.matchAll(/\brecord\s+([A-Za-z_]\w*)\s*(<[^>]*>)?\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const close = findClose(code, open);
    const typeParams = new Set((m[2] ?? '').replace(/[<>]/g, '').split(',').map((s) => s.trim().split(/\s/)[0]).filter(Boolean));
    const fields: FieldDef[] = [];
    for (const p of splitTopLevel(code.slice(open + 1, close), ',')) {
      const { rest, anns } = stripJavaModifiers(p);
      fields.push(...javaField(rest, anns, typeParams));
    }
    const brace = code.indexOf('{', close);
    const endLine = lineOf(brace >= 0 ? findClose(code, brace) : close);
    const head = headerAnnotations(code, m.index!);
    res.models.push({
      name: m[1],
      language: 'java',
      fields,
      extends: [],
      naming: namingFromAnnotations(head.annotations),
      line: declLine(code, m.index!, lineOf),
      endLine,
      isDto: looksLikeDto(m[1], head.annotations, fields.length),
    });
  }

  for (const m of code.matchAll(/\bclass\s+([A-Za-z_]\w*)\s*/g)) {
    let pos = m.index! + m[0].length;
    let typeParams = new Set<string>();
    if (code[pos] === '<') {
      const close = findClose(code, pos);
      typeParams = new Set(splitTopLevel(code.slice(pos + 1, close), ',').map((s) => s.split(/\s/)[0]));
      pos = close + 1;
    }
    const open = code.indexOf('{', pos);
    if (open < 0) continue;
    const tail = code.slice(pos, open);
    if (/[;=()]/.test(tail)) continue; // not a declaration (e.g. "Foo.class;")
    const ext = tail.match(/\bextends\s+([\w.]+)/);
    const close = findClose(code, open);
    const body = code.slice(open + 1, close);
    const fields: FieldDef[] = [];
    for (const ch of topLevelChunks(body)) {
      let text = ch.text;
      if (ch.block !== undefined) {
        // `int[] a = {1, 2};` is a field with an array initializer; anything else is a method/type/initializer
        if (!/=\s*$/.test(text)) continue;
      }
      if (!text || text.startsWith('=')) continue;
      const { rest, mods, anns } = stripJavaModifiers(text);
      if (mods.has('static')) continue;
      const eq = indexOfTopLevel(rest, '=');
      const decl = (eq >= 0 ? rest.slice(0, eq) : rest).trim();
      if (!decl || decl.includes('(') || /^(class|interface|enum|record)\b/.test(decl)) continue;
      text = decl;
      fields.push(...javaField(text, anns, typeParams));
    }
    const head = headerAnnotations(code, m.index!);
    res.models.push({
      name: m[1],
      language: 'java',
      fields,
      extends: ext ? [parseGenericType(ext[1]).name] : [],
      naming: namingFromAnnotations(head.annotations),
      line: declLine(code, m.index!, lineOf),
      endLine: lineOf(close),
      isDto: looksLikeDto(m[1], head.annotations, fields.length) && !/\babstract\b/.test(head.modifiers),
    });
  }
  return res;
}

/* ------------------------------------------------------------------------ */
/* Kotlin                                                                    */
/* ------------------------------------------------------------------------ */

const KT_MODS = /^(override|private|public|internal|protected|open|vararg|lateinit|const|final|abstract|inline)\s+/;

function kotlinProp(text: string, typeParams: Set<string>, requireValVar: boolean): FieldDef | undefined {
  let { annotations, rest } = takeAnnotations(text);
  let isPrivate = false;
  for (let m = rest.match(KT_MODS); m; m = rest.match(KT_MODS)) {
    if (m[1] === 'private' || m[1] === 'protected') isPrivate = true;
    rest = rest.slice(m[0].length);
    const more = takeAnnotations(rest);
    annotations = annotations.concat(more.annotations);
    rest = more.rest;
  }
  if (isPrivate) return undefined;
  const m = rest.match(/^(?:(val|var)\s+)?([A-Za-z_]\w*|`[^`]+`)\s*:\s*([\s\S]+)$/);
  if (!m || (requireValVar && !m[1])) return undefined;
  const eq = indexOfTopLevel(m[3], '=');
  const typeStr = (eq >= 0 ? m[3].slice(0, eq) : m[3]).replace(/\s+by\s+[\s\S]*$/, '').trim();
  const node = parseGenericType(typeStr);
  const type = mapGenericType(node, typeParams);
  const hasDefault = eq >= 0;
  return buildField(m[2].replace(/`/g, ''), type, annotations, node.nullable || hasDefault);
}

export function parseKotlin(src: string): ParseResult {
  const code = stripComments(src, { line: ['//'], block: true, triple: true });
  const lineOf = lineIndex(code);
  const res = emptyResult();
  parseEnums(code, /\benum\s+class\s+([A-Za-z_]\w*)[^{]*\{/g, lineOf, res);

  for (const m of code.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)) {
    const head = headerAnnotations(code, m.index!);
    if (/\b(enum|annotation)\s*$/.test(head.modifiers.trim().split(/\s+/).slice(-1)[0] ?? '') || /\benum\s+$/.test(code.slice(Math.max(0, m.index! - 6), m.index!))) {
      continue;
    }
    let pos = m.index! + m[0].length;
    let typeParams = new Set<string>();
    const gen = code.slice(pos).match(/^\s*</);
    if (gen) {
      const lt = pos + gen[0].length - 1;
      const close = findClose(code, lt);
      typeParams = new Set(splitTopLevel(code.slice(lt + 1, close), ',').map((s) => s.replace(/^(in|out|reified)\s+/, '').split(/[\s:]/)[0]));
      pos = close + 1;
    }
    const fields: FieldDef[] = [];
    const ctor = code.slice(pos).match(/^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:(?:private|public|internal|protected)\s+)?(?:constructor\s*)?\(/);
    let endIdx = pos;
    if (ctor) {
      const open = pos + ctor[0].length - 1;
      const close = findClose(code, open);
      for (const p of splitTopLevel(code.slice(open + 1, close), ',')) {
        const f = kotlinProp(p, typeParams, false);
        if (f) fields.push(f);
      }
      pos = close + 1;
      endIdx = close;
    }
    const extendsList: string[] = [];
    const sup = code.slice(pos).match(/^\s*:\s*([^{\n]+?)\s*(?=\{|\n|$)/);
    if (sup) {
      for (const s of splitTopLevel(sup[1].replace(/\([^)]*\)/g, ''), ',')) {
        const name = parseGenericType(s.split(/\s+by\s+/)[0]).name;
        if (name) extendsList.push(name);
      }
      pos += sup[0].length;
    }
    const bodyOpen = code.slice(pos).match(/^\s*\{/);
    if (bodyOpen) {
      const open = pos + bodyOpen[0].length - 1;
      const close = findClose(code, open);
      endIdx = close;
      for (const ch of topLevelChunks(code.slice(open + 1, close), { newlineTerminates: true })) {
        if (ch.block !== undefined && !/=\s*$/.test(ch.text)) continue;
        const f = kotlinProp(ch.text.replace(/=\s*$/, '= x'), typeParams, true);
        if (f) fields.push(f);
      }
    }
    const isData = /\bdata\s*$/.test(head.modifiers.trim()) || /\bdata\s+$/.test(code.slice(Math.max(0, m.index! - 6), m.index!));
    res.models.push({
      name: m[1],
      language: 'kotlin',
      fields,
      extends: extendsList,
      naming: namingFromAnnotations(head.annotations),
      line: declLine(code, m.index!, lineOf),
      endLine: lineOf(endIdx),
      isDto: (isData || looksLikeDto(m[1], head.annotations, fields.length)) && fields.length > 0 && !/\babstract\b/.test(head.modifiers),
    });
  }
  return res;
}

