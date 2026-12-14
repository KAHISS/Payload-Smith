import { emptyResult, FieldDef, ParseResult } from '../model';
import { buildField, isPrimitiveKeyword, looksLikeDto, mapGenericType, parseGenericType } from './common';
import { declLine, headerBefore } from './jvm';
import { findClose, indexOfTopLevel, lineIndex, splitTopLevel, str, stripComments, takeAnnotations, topLevelChunks } from './text';

/** C# classes/records/structs (ASP.NET Core DTOs). System.Text.Json web defaults => camelCase. */

const MODS = /^(public|private|protected|internal|required|virtual|override|new|static|readonly|sealed|abstract|partial|unsafe|init)\s+/;

function csProp(header: string, typeParams: Set<string>): FieldDef | undefined {
  const { annotations, rest: afterAnns } = takeAnnotations(header);
  let rest = afterAnns;
  const mods = new Set<string>();
  for (let m = rest.match(MODS); m; m = rest.match(MODS)) {
    mods.add(m[1]);
    rest = rest.slice(m[0].length);
  }
  if (mods.has('static') || mods.has('private') || mods.has('protected')) return undefined;
  const pm = rest.match(/^([\s\S]+?)\s+([A-Za-z_]\w*)$/);
  if (!pm) return undefined;
  const node = parseGenericType(pm[1]);
  const type = mapGenericType(node, typeParams);
  return buildField(pm[2], type, annotations, node.nullable && !isPrimitiveKeyword(node), mods.has('required'));
}

export function parseCSharp(src: string): ParseResult {
  const code = stripComments(src, { line: ['//'], block: true });
  const lineOf = lineIndex(code);
  const res = emptyResult();

  for (const m of code.matchAll(/\benum\s+([A-Za-z_]\w*)[^{;]*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const values: string[] = [];
    for (const part of splitTopLevel(code.slice(open + 1, findClose(code, open)), ',')) {
      const { annotations, rest } = takeAnnotations(part);
      const member = annotations.find((a) => a.name === 'EnumMember' || a.name === 'JsonStringEnumMemberName');
      const explicit = member ? str(member.args.Value ?? member.args['0']) : undefined;
      const id = rest.match(/^([A-Za-z_]\w*)/);
      if (explicit) values.push(explicit);
      else if (id) values.push(id[1]);
    }
    res.enums.push({ name: m[1], values, line: lineOf(m.index!) });
  }

  for (const m of code.matchAll(/\b(class|struct|record(?:\s+class|\s+struct)?)\s+([A-Za-z_]\w*)\s*/g)) {
    let pos = m.index! + m[0].length;
    let typeParams = new Set<string>();
    if (code[pos] === '<') {
      const close = findClose(code, pos);
      typeParams = new Set(splitTopLevel(code.slice(pos + 1, close), ',').map((s) => s.trim()));
      pos = close + 1;
    }
    const fields: FieldDef[] = [];
    let endIdx = pos;
    const paren = code.slice(pos).match(/^\s*\(/);
    if (paren) {
      const open = pos + paren[0].length - 1;
      const close = findClose(code, open);
      for (const p of splitTopLevel(code.slice(open + 1, close), ',')) {
        const eq = indexOfTopLevel(p, '=');
        const f = csProp(eq >= 0 ? p.slice(0, eq).trim() : p, typeParams);
        if (f) {
          if (eq >= 0) f.optional = true;
          fields.push(f);
        }
      }
      pos = close + 1;
      endIdx = close;
    }
    const brace = code.indexOf('{', pos);
    const semi = code.indexOf(';', pos);
    const hasBody = brace >= 0 && (semi < 0 || brace < semi);
    const tail = code.slice(pos, hasBody ? brace : semi >= 0 ? semi : pos);
    if (/[=]/.test(tail)) continue;
    const bases = (tail.match(/^\s*:\s*([^{;]+?)\s*(?:\bwhere\b|$)/)?.[1] ?? '').trim();
    const baseNames = bases ? splitTopLevel(bases.replace(/\([^)]*\)/g, ''), ',').map((b) => parseGenericType(b).name) : [];
    if (hasBody) {
      const close = findClose(code, brace);
      endIdx = close;
      for (const ch of topLevelChunks(code.slice(brace + 1, close))) {
        if (ch.block === undefined) continue;
        if (!/^\s*(?:(?:public|private|protected|internal)\s+)?(?:get|set|init)\b/.test(ch.block)) continue;
        if (!/\bpublic\b/.test(ch.text)) continue;
        const f = csProp(ch.text, typeParams);
        if (f) fields.push(f);
      }
    }
    const head = takeAnnotations(headerBefore(code, m.index!).trim()).annotations;
    const name = m[2];
    res.models.push({
      name,
      language: 'csharp',
      fields,
      extends: baseNames.filter((b) => !/^I[A-Z]/.test(b)),
      naming: 'camel',
      line: declLine(code, m.index!, lineOf),
      endLine: lineOf(endIdx),
      isDto:
        looksLikeDto(name, head, fields.length) &&
        !baseNames.some((b) => /^(ControllerBase|Controller|DbContext|Hub|Exception|BackgroundService|Profile|AbstractValidator)$/.test(b)),
    });
  }
  return res;
}
