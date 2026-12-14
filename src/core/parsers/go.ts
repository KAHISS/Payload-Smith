import { ANY, Constraints, emptyResult, FieldDef, ModelDef, ParseResult, prim, TypeRef } from '../model';
import { findClose, lineIndex, parseLiteral, stripComments, topLevelChunks } from './text';

/** Go structs with `json:"..."` and go-playground/validator (`validate`/`binding`) tags. */

const GO_PRIMS: Record<string, TypeRef> = {
  string: prim('string'),
  int: prim('int'),
  int8: prim('int'),
  int16: prim('int'),
  int32: prim('int'),
  uint: prim('int'),
  uint8: prim('int'),
  uint16: prim('int'),
  uint32: prim('int'),
  byte: prim('int'),
  int64: prim('long'),
  uint64: prim('long'),
  float32: prim('float'),
  float64: prim('float'),
  bool: prim('boolean'),
  rune: prim('char'),
  Time: prim('datetime'),
  Duration: prim('long'),
  UUID: prim('uuid'),
  Decimal: prim('decimal'),
  RawMessage: ANY,
  any: ANY,
  NullString: prim('string'),
  NullInt64: prim('long'),
  NullInt32: prim('int'),
  NullFloat64: prim('float'),
  NullBool: prim('boolean'),
  NullTime: prim('datetime'),
};

export function parseGoType(raw: string, ctx: { res: ParseResult; hint: string; line: number }): { type: TypeRef; pointer: boolean } {
  const s = raw.trim();
  if (s.startsWith('*')) return { type: parseGoType(s.slice(1), ctx).type, pointer: true };
  if (s === '[]byte') return { type: prim('bytes'), pointer: false };
  const arr = s.match(/^\[\d*\]([\s\S]+)$/);
  if (arr) return { type: { kind: 'array', of: parseGoType(arr[1], ctx).type }, pointer: false };
  if (s.startsWith('map[')) {
    const close = findClose(s, 3);
    return { type: { kind: 'map', key: parseGoType(s.slice(4, close), ctx).type, value: parseGoType(s.slice(close + 1), ctx).type }, pointer: false };
  }
  if (/^interface\s*\{\s*\}$/.test(s)) return { type: ANY, pointer: false };
  if (s.startsWith('struct')) {
    const open = s.indexOf('{');
    const model: ModelDef = { name: ctx.hint, language: 'go', fields: [], extends: [], naming: 'asis', line: ctx.line, endLine: ctx.line, isDto: false };
    ctx.res.models.push(model);
    parseStructBody(s.slice(open + 1, findClose(s, open)), model, ctx.res, ctx.line);
    return { type: { kind: 'ref', name: model.name }, pointer: false };
  }
  const name = s.replace(/\[[\s\S]*\]$/, '').split('.').pop()!;
  if (GO_PRIMS[name]) return { type: GO_PRIMS[name], pointer: /^Null/.test(name) };
  return { type: { kind: 'ref', name }, pointer: false };
}

function applyValidateTag(rules: string[], f: FieldDef) {
  const c: Constraints = f.constraints;
  const coll = f.type.kind === 'array' || f.type.kind === 'map';
  const numeric = f.type.kind === 'primitive' && /^(int|long|float|decimal)$/.test(f.type.name);
  for (const rule of rules) {
    if (rule === 'dive') break; // following rules apply to elements
    const [k, v] = rule.split('=');
    const n = v !== undefined ? Number(v) : NaN;
    switch (k) {
      case 'required':
        f.optional = false;
        break;
      case 'omitempty':
        f.optional = true;
        break;
      case 'email':
        c.format = 'email';
        break;
      case 'url':
      case 'uri':
      case 'http_url':
        c.format = 'url';
        break;
      case 'uuid':
      case 'uuid4':
      case 'uuid_rfc4122':
        c.format = 'uuid';
        break;
      case 'e164':
        c.format = 'phone';
        break;
      case 'ip':
      case 'ipv4':
        c.format = 'ipv4';
        break;
      case 'alpha':
        c.format = 'alpha';
        break;
      case 'alphanum':
        c.format = 'alphanumeric';
        break;
      case 'numeric':
      case 'number':
        c.format = 'numeric';
        break;
      case 'datetime':
        if (v) c.datePattern = goLayoutToPattern(v);
        break;
      case 'oneof':
        if (v) f.type = { kind: 'literal', values: v.split(' ').filter(Boolean).map((x) => (numeric && !Number.isNaN(Number(x)) ? Number(x) : x)) };
        break;
      case 'min':
      case 'gte':
      case 'gt':
      case 'max':
      case 'lte':
      case 'lt':
      case 'len': {
        if (Number.isNaN(n)) break;
        const lower = k === 'min' || k === 'gte' || k === 'gt' || k === 'len';
        const upper = k === 'max' || k === 'lte' || k === 'lt' || k === 'len';
        if (numeric) {
          if (lower) {
            c.min = n;
            c.exclusiveMin = k === 'gt';
          }
          if (upper) {
            c.max = n;
            c.exclusiveMax = k === 'lt';
          }
        } else if (coll) {
          if (lower) c.minItems = k === 'gt' ? n + 1 : n;
          if (upper) c.maxItems = k === 'lt' ? n - 1 : n;
        } else {
          if (lower) c.minLength = k === 'gt' ? n + 1 : n;
          if (upper) c.maxLength = k === 'lt' ? n - 1 : n;
        }
        break;
      }
      default:
        break;
    }
  }
}

/** Go reference-time layout ("2006-01-02") to a Java-like pattern understood by the formatter. */
function goLayoutToPattern(layout: string): string {
  return layout
    .replace('2006', 'yyyy')
    .replace('01', 'MM')
    .replace('02', 'dd')
    .replace('15', 'HH')
    .replace('04', 'mm')
    .replace('05', 'ss');
}

function parseStructBody(body: string, model: ModelDef, res: ParseResult, line: number) {
  const chunks = topLevelChunks(body, { newlineTerminates: true });
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i];
    let text = ch.text;
    if (ch.block !== undefined) {
      // inline struct: "Address struct" + {block} + next chunk holding the tag
      text = `${text} {${ch.block}}`;
      const next = chunks[i + 1];
      if (next && next.text.startsWith('`') && next.block === undefined) {
        text += ' ' + next.text;
        i++;
      }
    }
    const tagM = text.match(/`([^`]*)`\s*$/);
    const tag = tagM?.[1] ?? '';
    const decl = (tagM ? text.slice(0, tagM.index) : text).trim();
    if (!decl) continue;
    const jsonTag = tag.match(/\bjson:"([^"]*)"/)?.[1];
    const [jsonName, ...jsonOpts] = (jsonTag ?? '').split(',');
    if (jsonName === '-') continue;
    const embedded = decl.match(/^\*?([\w.]+)$/);
    if (embedded) {
      const name = embedded[1].split('.').pop()!;
      if (jsonName) {
        model.fields.push({ name: jsonName, jsonName, type: { kind: 'ref', name }, optional: false, constraints: {} });
      } else model.extends.push(name);
      continue;
    }
    const fm = decl.match(/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+([\s\S]+)$/);
    if (!fm) continue;
    const names = fm[1].split(',').map((s) => s.trim());
    for (const n of names) {
      if (!/^[A-Z]/.test(n)) continue; // unexported: not serialized
      const { type, pointer } = parseGoType(fm[2], { res, hint: model.name + n, line });
      const f: FieldDef = { name: n, type, optional: pointer || jsonOpts.includes('omitempty'), constraints: {} };
      if (jsonName && names.length === 1) f.jsonName = jsonName;
      if (jsonOpts.includes('string') && type.kind === 'primitive') f.type = prim('string');
      const rules = tag.match(/\b(?:validate|binding):"([^"]*)"/)?.[1];
      if (rules) applyValidateTag(rules.split(','), f);
      const ex = tag.match(/\bexample:"([^"]*)"/)?.[1]; // swaggo
      if (ex !== undefined) {
        const v = parseLiteral(ex);
        f.example = typeof v === 'number' || typeof v === 'boolean' ? v : ex;
      }
      model.fields.push(f);
    }
  }
}

export function parseGo(src: string): ParseResult {
  const code = stripComments(src, { line: ['//'], block: true, backtick: true });
  const lineOf = lineIndex(code);
  const res = emptyResult();

  for (const m of code.matchAll(/\btype\s+([A-Za-z_]\w*)(\s*\[[^\]]*\])?\s+struct\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const close = findClose(code, open);
    const line = lineOf(m.index!);
    const model: ModelDef = { name: m[1], language: 'go', fields: [], extends: [], naming: 'asis', line, endLine: lineOf(close), isDto: true };
    res.models.push(model);
    parseStructBody(code.slice(open + 1, close), model, res, line);
    model.isDto = model.fields.length > 0 || model.extends.length > 0;
  }

  // "enums": type Status string + const ( StatusActive Status = "active" ... )
  for (const m of code.matchAll(/\btype\s+([A-Za-z_]\w*)\s+(string|u?int\d*|float\d*)\s*$/gm)) {
    const name = m[1];
    const values: Array<string | number> = [];
    let iota = -1;
    for (const c of code.matchAll(new RegExp(`^\\s*[A-Za-z_]\\w*\\s+${name}\\s*=\\s*(.+)$`, 'gm'))) {
      const rhs = c[1].trim();
      if (rhs === 'iota') iota = 0;
      const v = parseLiteral(rhs);
      if (typeof v === 'string' || typeof v === 'number') values.push(v);
      else if (iota >= 0) values.push(iota++);
    }
    if (values.length) res.enums.push({ name, values, line: lineOf(m.index!) });
    else res.aliases.push({ name, type: GO_PRIMS[m[2]] ?? prim('string'), line: lineOf(m.index!) });
  }
  return res;
}
