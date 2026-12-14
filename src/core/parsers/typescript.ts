import { ANY, emptyResult, FieldDef, ModelDef, ParseResult, prim, TypeRef } from '../model';
import { applyAnnotations, looksLikeDto } from './common';
import { declLine, headerBefore } from './jvm';
import {
  Annotation,
  findClose,
  indexOfTopLevel,
  lineIndex,
  parseLiteral,
  skipString,
  splitTopLevel,
  stripComments,
  takeAnnotations,
  topLevelChunks,
} from './text';

interface Ctx {
  res: ParseResult;
  typeParams: Set<string>;
  line: number;
}

const TS_PRIMS: Record<string, TypeRef> = {
  string: prim('string'),
  String: prim('string'),
  number: prim('number'),
  Number: prim('number'),
  bigint: prim('long'),
  boolean: prim('boolean'),
  Boolean: prim('boolean'),
  Date: prim('datetime'),
  any: ANY,
  unknown: ANY,
  object: ANY,
  Object: ANY,
  ObjectId: prim('string'),
  Buffer: prim('bytes'),
  Uint8Array: prim('bytes'),
  Blob: prim('bytes'),
};

const ARRAYS = /^(Array|ReadonlyArray|Set|ReadonlySet|Iterable)$/;
const MAPS = /^(Record|Map|ReadonlyMap)$/;
const UNWRAP = /^(Partial|Required|Readonly|NonNullable|Promise|Omit|Pick|DeepPartial|Observable|Awaited)$/;

function stripParens(s: string): string {
  while (s.startsWith('(') && findClose(s, 0) === s.length - 1) s = s.slice(1, -1).trim();
  return s;
}

export function parseTsType(raw: string, ctx: Ctx, hint: string): { type: TypeRef; nullable: boolean } {
  const s = stripParens(raw.trim());
  const alts = splitTopLevel(s, '|');
  if (alts.length > 1) {
    const parts = alts.map((a) => parseTsType(a, ctx, hint));
    const nonNull = parts.filter((p) => p.type.kind !== 'null');
    const nullable = nonNull.length !== parts.length;
    if (nonNull.length === 1) return { type: nonNull[0].type, nullable };
    if (nonNull.every((p) => p.type.kind === 'literal')) {
      return { type: { kind: 'literal', values: nonNull.flatMap((p) => (p.type.kind === 'literal' ? p.type.values : [])) }, nullable };
    }
    return { type: { kind: 'union', of: nonNull.map((p) => p.type) }, nullable };
  }
  const inter = splitTopLevel(s, '&');
  if (inter.length > 1) {
    const anon = anonModel(hint, ctx);
    for (const part of inter) {
      const p = stripParens(part);
      if (p.startsWith('{')) anon.fields.push(...parseMembers(p.slice(1, -1), ctx, hint));
      else {
        const t = parseTsType(p, ctx, hint).type;
        if (t.kind === 'ref') anon.extends.push(t.name);
      }
    }
    return { type: { kind: 'ref', name: anon.name }, nullable: false };
  }
  if (s.endsWith('[]')) return { type: { kind: 'array', of: parseTsType(s.slice(0, -2), ctx, hint).type }, nullable: false };
  if (s === 'null' || s === 'undefined' || s === 'void') return { type: { kind: 'null' }, nullable: true };
  if (s.startsWith('{')) {
    const inner = s.slice(1, findClose(s, 0)).trim();
    const idx = inner.match(/^\[\s*\w+\s*:\s*(\w+)\s*\]\s*\??\s*:\s*([\s\S]+?);?$/);
    if (idx) return { type: { kind: 'map', key: prim('string'), value: parseTsType(idx[2], ctx, hint).type }, nullable: false };
    const anon = anonModel(hint, ctx);
    anon.fields.push(...parseMembers(inner, ctx, hint));
    return { type: { kind: 'ref', name: anon.name }, nullable: false };
  }
  if (s.startsWith('[')) {
    const items = splitTopLevel(s.slice(1, -1), ',').map((x) => parseTsType(x.replace(/^\.\.\./, '').replace(/^\w+\??\s*:\s*/, ''), ctx, hint).type);
    return { type: { kind: 'array', of: items.length === 1 ? items[0] : { kind: 'union', of: items } }, nullable: false };
  }
  const lit = parseLiteral(s);
  if ((typeof lit === 'string' && /^['"`]/.test(s)) || typeof lit === 'number' || typeof lit === 'boolean') {
    return { type: { kind: 'literal', values: [lit] }, nullable: false };
  }
  const m = s.match(/^([\w$.]+)\s*(?:<([\s\S]*)>)?$/);
  if (!m) return { type: ANY, nullable: false };
  const name = m[1].slice(m[1].lastIndexOf('.') + 1);
  const args = m[2] !== undefined ? splitTopLevel(m[2], ',') : [];
  if (ctx.typeParams.has(name)) return { type: ANY, nullable: false };
  if (TS_PRIMS[name]) return { type: TS_PRIMS[name], nullable: false };
  if (ARRAYS.test(name)) return { type: { kind: 'array', of: args[0] ? parseTsType(args[0], ctx, hint).type : ANY }, nullable: false };
  if (MAPS.test(name)) {
    return {
      type: { kind: 'map', key: args[0] ? parseTsType(args[0], ctx, hint).type : prim('string'), value: args[1] ? parseTsType(args[1], ctx, hint).type : ANY },
      nullable: false,
    };
  }
  if (UNWRAP.test(name)) return parseTsType(args[0] ?? 'any', ctx, hint);
  return { type: { kind: 'ref', name }, nullable: false };
}

function anonModel(hint: string, ctx: Ctx): ModelDef {
  let name = hint;
  for (let i = 2; ctx.res.models.some((m) => m.name === name); i++) name = `${hint}${i}`;
  const m: ModelDef = { name, language: 'typescript', fields: [], extends: [], line: ctx.line, endLine: ctx.line, isDto: false };
  ctx.res.models.push(m);
  return m;
}

const pascal = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const MODIFIERS = /^(public|private|protected|readonly|declare|static|abstract|override|accessor|export|declare)\s+/;

/** Parses interface / type-literal / class members. */
export function parseMembers(body: string, ctx: Ctx, owner: string): FieldDef[] {
  const fields: FieldDef[] = [];
  let pending: Annotation[] = [];
  for (const ch of topLevelChunks(body, { newlineTerminates: true, commaTerminates: true, angles: true })) {
    let { annotations, rest } = takeAnnotations(ch.text);
    annotations = pending.concat(annotations);
    if (!rest && ch.block === undefined) {
      pending = annotations;
      continue;
    }
    pending = [];
    let skip = false;
    for (let m = rest.match(MODIFIERS); m; m = rest.match(MODIFIERS)) {
      if (m[1] === 'static' || m[1] === 'private' || m[1] === 'protected') skip = true;
      rest = rest.slice(m[0].length);
    }
    if (skip) continue;
    if (ch.block !== undefined) {
      // `address: { street: string }` or `x = { ... }`; anything else is a method
      if (/:\s*$/.test(rest)) rest = `${rest} {${ch.block}}`;
      else if (/=\s*$/.test(rest)) rest = `${rest} {}`;
      else continue;
    }
    const pm = rest.match(/^(['"]?)([\w$-]+)\1\s*(\?|!)?\s*([:=])\s*([\s\S]*)$/);
    if (!pm) continue;
    const name = pm[2];
    let typeStr: string;
    let init: string | undefined;
    if (pm[4] === ':') {
      const eq = indexOfTopLevel(pm[5], '=');
      typeStr = eq >= 0 ? pm[5].slice(0, eq) : pm[5];
      init = eq >= 0 ? pm[5].slice(eq + 1) : undefined;
    } else {
      typeStr = '';
      init = pm[5];
    }
    typeStr = typeStr.trim().replace(/[;,]$/, '');
    if (indexOfTopLevel(typeStr, '=>') >= 0 && !typeStr.startsWith('{')) continue; // function-typed member
    let type: TypeRef;
    let nullable = false;
    if (typeStr) {
      const r = parseTsType(typeStr, ctx, owner + pascal(name));
      type = r.type;
      nullable = r.nullable;
    } else {
      const v = parseLiteral(init);
      type = typeof v === 'string' ? prim('string') : typeof v === 'number' ? prim('number') : typeof v === 'boolean' ? prim('boolean') : ANY;
    }
    const f: FieldDef = { name, type, optional: pm[3] === '?' || nullable || (init !== undefined && init.trim() !== ''), constraints: {} };
    const fx = applyAnnotations(annotations, type, f.constraints);
    if (fx.ignore) continue;
    if (fx.type) f.type = fx.type;
    if (fx.required) f.optional = false;
    if (fx.optional) f.optional = true;
    if (fx.jsonName) f.jsonName = fx.jsonName;
    if (fx.example !== undefined) f.example = fx.example;
    if (annotations.some((a) => a.name === 'IsInt') && f.type.kind === 'primitive' && f.type.name === 'number') f.type = prim('int');
    fields.push(f);
  }
  return fields;
}

function typeParamsOf(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(splitTopLevel(raw.replace(/^<|>$/g, ''), ',').map((p) => p.split(/[\s=]/)[0]));
}

/** `PartialType(CreateUserDto)`, `Base<T>`, `OmitType(X, ['a'])` -> [CreateUserDto] */
function extendsNames(clause: string): string[] {
  const out: string[] = [];
  for (const part of splitTopLevel(clause, ',')) {
    const call = part.match(/^(\w+)\(([\s\S]*)\)$/);
    if (call) {
      out.push(...extendsNames(splitTopLevel(call[2], ',')[0] ?? ''));
      continue;
    }
    const name = part.replace(/<[\s\S]*>$/, '').trim();
    if (/^[\w$.]+$/.test(name)) out.push(name.slice(name.lastIndexOf('.') + 1));
  }
  return out;
}

const UI_SUFFIX = /(Props|State|Context|Theme|Styles?|Ref|Handler|Callback|Store|Slice|Action|Reducer|Hook|Component|Page|Screen|View)$/;

export function parseTypeScript(src: string): ParseResult {
  const code = stripComments(src, { line: ['//'], block: true, backtick: true });
  const lineOf = lineIndex(code);
  const res = emptyResult();

  for (const m of code.matchAll(/\benum\s+([A-Za-z_$][\w$]*)\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const body = code.slice(open + 1, findClose(code, open));
    const values: Array<string | number> = [];
    let next = 0;
    for (const part of splitTopLevel(body, ',')) {
      const em = part.match(/^(['"]?)([\w$]+)\1\s*(?:=\s*([\s\S]+))?$/);
      if (!em) continue;
      const v = parseLiteral(em[3]);
      if (typeof v === 'string') values.push(v);
      else if (typeof v === 'number') {
        values.push(v);
        next = v + 1;
      } else values.push(next++);
    }
    res.enums.push({ name: m[1], values, line: lineOf(m.index!) });
  }

  for (const m of code.matchAll(/\b(interface|class)\s+([A-Za-z_$][\w$]*)\s*/g)) {
    let pos = m.index! + m[0].length;
    let typeParams = new Set<string>();
    if (code[pos] === '<') {
      const close = findClose(code, pos);
      typeParams = typeParamsOf(code.slice(pos, close + 1));
      pos = close + 1;
    }
    // find the body "{" at depth 0 (heritage clauses can contain calls with braces, rarely)
    let open = -1;
    for (let i = pos, depth = 0; i < code.length; i++) {
      const c = code[i];
      if (c === '"' || c === "'" || c === '`') {
        i = skipString(code, i) - 1;
        continue;
      }
      if (c === '(' || c === '<' || c === '[') depth++;
      else if (c === ')' || c === ']' || (c === '>' && code[i - 1] !== '=')) depth--;
      else if (c === '{' && depth <= 0) {
        open = i;
        break;
      } else if (c === ';' && depth <= 0) break;
    }
    if (open < 0) continue;
    const heritage = code.slice(pos, open);
    if (/[=;]/.test(heritage.replace(/=>/g, ''))) continue;
    const ext = heritage.match(/\bextends\s+([\s\S]+?)(?:\bimplements\b|$)/);
    const close = findClose(code, open);
    const name = m[2];
    const ctx: Ctx = { res, typeParams, line: declLine(code, m.index!, lineOf) };
    const fields = parseMembers(code.slice(open + 1, close), ctx, name);
    const decorators = m[1] === 'class' ? takeAnnotations(headerBefore(code, m.index!).replace(/\b(export|default|abstract|declare)\b/g, ' ').trim()).annotations : [];
    res.models.push({
      name,
      language: 'typescript',
      fields,
      extends: ext ? extendsNames(ext[1].trim()) : [],
      line: ctx.line,
      endLine: lineOf(close),
      isDto: looksLikeDto(name, decorators, fields.length) && !UI_SUFFIX.test(name),
    });
  }

  for (const m of code.matchAll(/\btype\s+([A-Za-z_$][\w$]*)\s*(<[^=]*?>)?\s*=\s*/g)) {
    const start = m.index! + m[0].length;
    // RHS ends at ";" or a newline at depth 0 that isn't followed by a continuation
    let end = start;
    let depth = 0;
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '"' || c === "'" || c === '`') {
        end = skipString(code, end) - 1;
        continue;
      }
      if ('([{<'.includes(c)) depth++;
      else if (')]}'.includes(c) || (c === '>' && code[end - 1] !== '=')) depth--;
      else if (depth <= 0 && c === ';') break;
      else if (depth <= 0 && c === '\n') {
        const acc = code.slice(start, end).trim();
        const nextCh = code.slice(end + 1).match(/^\s*(\S)/)?.[1] ?? '';
        if (acc && !/[|&=,(<:]$/.test(acc) && !'|&'.includes(nextCh)) break;
      }
    }
    const rhs = code.slice(start, end).trim();
    const name = m[1];
    const ctx: Ctx = { res, typeParams: typeParamsOf(m[2]), line: lineOf(m.index!) };
    const before = res.models.length;
    const { type } = parseTsType(rhs, ctx, name);
    // an object literal / intersection becomes an anonymous model named after the hint: rename it to the alias
    const created = res.models.slice(before).find((x) => x.name === name);
    if (created && type.kind === 'ref' && type.name === name) {
      created.endLine = lineOf(end);
      created.isDto = created.fields.length > 0 && !UI_SUFFIX.test(name);
    } else {
      res.aliases.push({ name, type, line: ctx.line });
    }
  }
  return res;
}
