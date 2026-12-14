import { applyNaming, GeneratorOptions, PayloadGenerator } from './generator';
import { NameInfo, nameInfo } from './heuristics';
import { Constraints, ModelDef, PrimitiveName, StringFormat, TypeRef } from './model';
import { Registry } from './registry';

/**
 * Invalid payloads for negative tests: a valid payload is generated first, then
 * every rule the DTO declares (required, type, length, range, pattern, format,
 * past/future, list size, enum) yields one case that breaks exactly that rule.
 */

export type ViolationRule =
  | 'missing'
  | 'null'
  | 'type'
  | 'enum'
  | 'minLength'
  | 'maxLength'
  | 'min'
  | 'max'
  | 'pattern'
  | 'format'
  | 'past'
  | 'future'
  | 'minItems'
  | 'maxItems';

export type JsonPath = Array<string | number>;

export interface Violation {
  /** Stable identifier (path + rule), used to regenerate the same case. */
  id: string;
  /** Where the bad value goes; numbers are array indexes. Empty = the whole payload. */
  path: JsonPath;
  rule: ViolationRule;
  /** The limit, format, expected type or allowed values that the case breaks. */
  detail?: string | number;
  /** The bad value. Ignored when `remove` is set. */
  value?: unknown;
  /** Remove the key instead of setting a value. */
  remove?: boolean;
}

export interface InvalidCase {
  violation: Violation;
  payload: unknown;
}

const BAD_FORMAT: Record<StringFormat | 'time', string> = {
  email: 'not-an-email',
  url: 'not a url',
  uuid: 'not-a-uuid',
  cpf: '11111111111',
  cnpj: '11111111111111',
  phone: 'not-a-phone',
  date: '2024-13-45',
  datetime: '2024-13-45T25:61:00',
  time: '25:61:00',
  ipv4: '999.999.999.999',
  ipv6: 'not:an:ipv6',
  creditcard: '4111111111111112',
  hex: 'xyz!',
  alpha: '12345',
  alphanumeric: '!@#$%',
  numeric: 'abc',
};

const STRINGY = new Set<PrimitiveName>(['string', 'char', 'email', 'url', 'uuid', 'ip', 'date', 'datetime', 'time', 'duration', 'bytes']);
const NUMERIC = new Set<PrimitiveName>(['int', 'long', 'float', 'decimal', 'number']);
const INTEGER = new Set<PrimitiveName>(['int', 'long']);

export class InvalidPayloadGenerator extends PayloadGenerator {
  constructor(registry: Registry, options: Partial<GeneratorOptions> = {}) {
    // every optional field and at least one list item must exist, so each rule has somewhere to go
    super(registry, { ...options, optionalFields: 'include', arrayMin: Math.max(1, options.arrayMin ?? 1) });
  }

  /** A valid payload plus every rule of the DTO that can be broken. */
  generateInvalid(typeName: string): { base: unknown; violations: Violation[] } {
    const base = this.generate(typeName);
    const out: Violation[] = [];
    this.walkType({ kind: 'ref', name: typeName }, {}, nameInfo(typeName), [], 0, [], out, true);
    const seen = new Set<string>();
    const violations = out.filter((v) => !seen.has(v.id) && !!seen.add(v.id));
    return { base, violations };
  }

  /** One payload per rule (cases whose path does not exist in the payload are skipped). */
  generateCases(typeName: string): InvalidCase[] {
    const { base, violations } = this.generateInvalid(typeName);
    return violations.flatMap((v) => {
      const r = applyViolation(base, v);
      return r ? [{ violation: v, payload: r.value }] : [];
    });
  }

  private walkModel(model: ModelDef, path: JsonPath, depth: number, stack: string[], out: Violation[]): void {
    const { fields, naming } = this.allFields(model);
    const style = this.keyStyle(naming);
    const inner = [...stack, model.name];
    for (const f of fields) {
      const p = [...path, f.jsonName ?? applyNaming(f.name, style)];
      if (!f.optional) {
        push(out, p, 'missing', { remove: true });
        push(out, p, 'null', { value: null });
      }
      this.walkType(f.type, f.constraints, nameInfo(f.name), p, depth + 1, inner, out);
    }
  }

  private walkType(t: TypeRef, c: Constraints, info: NameInfo, path: JsonPath, depth: number, stack: string[], out: Violation[], root = false): void {
    if (t.kind === 'ref' && !this.registry.models.has(t.name)) {
      const alias = this.registry.aliases.get(t.name);
      if (alias && !stack.includes(`alias:${t.name}`)) {
        this.walkType(alias.type, c, info, path, depth, [...stack, `alias:${t.name}`], out, root);
        return;
      }
    }
    switch (t.kind) {
      case 'primitive':
        this.primitive(t.name, t.format, c, info, path, depth, stack, out);
        return;
      case 'literal':
        push(out, path, 'enum', { value: 'INVALID_VALUE', detail: listValues(t.values) });
        return;
      case 'map':
        push(out, path, 'type', { value: 'not-an-object', detail: 'object' });
        return;
      case 'ref': {
        const e = this.registry.enums.get(t.name);
        if (e) {
          push(out, path, 'enum', { value: 'INVALID_VALUE', detail: listValues(e.values) });
          return;
        }
        const model = this.registry.models.get(t.name);
        if (!model) return;
        if (!root) push(out, path, 'type', { value: 'not-an-object', detail: 'object' });
        if (root || !this.wouldStop(t, { info, c, depth, stack })) this.walkModel(model, path, depth, stack, out);
        return;
      }
      case 'array': {
        push(out, path, 'type', { value: 'not-an-array', detail: 'array' });
        const ctx = { info, c, depth, stack };
        const itemCtx = this.itemCtx(t.of, ctx);
        if (c.minItems !== undefined && c.minItems > 0) {
          const items = Array.from({ length: c.minItems - 1 }, () => this.genType(t.of, itemCtx));
          push(out, path, 'minItems', { value: items, detail: c.minItems });
        }
        if (c.maxItems !== undefined) {
          const items = Array.from({ length: c.maxItems + 1 }, () => this.genType(t.of, itemCtx));
          push(out, path, 'maxItems', { value: items, detail: c.maxItems });
        }
        if (!this.wouldStop(t.of, ctx)) this.walkType(t.of, itemCtx.c, info, [...path, 0], depth, stack, out);
        return;
      }
      default:
        // union / null / any: anything goes
        return;
    }
  }

  private primitive(
    name: PrimitiveName,
    format: 'local' | undefined,
    c: Constraints,
    info: NameInfo,
    path: JsonPath,
    depth: number,
    stack: string[],
    out: Violation[],
  ): void {
    if (STRINGY.has(name)) push(out, path, 'type', { value: 12345, detail: 'string' });
    else if (NUMERIC.has(name)) push(out, path, 'type', { value: 'abc', detail: 'number' });
    else if (name === 'boolean') push(out, path, 'type', { value: 'not-a-boolean', detail: 'boolean' });

    const fmt: StringFormat | 'time' | undefined =
      c.format ??
      ({ email: 'email', url: 'url', uuid: 'uuid', ip: 'ipv4', date: 'date', datetime: 'datetime', time: 'time' } as const)[
        name as 'email' | 'url' | 'uuid' | 'ip' | 'date' | 'datetime' | 'time'
      ];
    if (fmt && STRINGY.has(name)) push(out, path, 'format', { value: BAD_FORMAT[fmt], detail: fmt });

    const temporal = name === 'date' || name === 'datetime' || name === 'time' ? name : fmt === 'date' || fmt === 'datetime' ? fmt : undefined;
    if (temporal && (c.past || c.future)) {
      const flipped: Constraints = { ...c, past: !!c.future, future: !!c.past };
      const value = this.genTemporal(temporal, temporal === 'datetime' ? format : 'local', { info, c: flipped, depth, stack });
      push(out, path, c.past ? 'past' : 'future', { value });
    }

    if (name === 'string') {
      if (c.minLength !== undefined && c.minLength > 0) push(out, path, 'minLength', { value: 'a'.repeat(c.minLength - 1), detail: c.minLength });
      if (c.maxLength !== undefined) push(out, path, 'maxLength', { value: 'a'.repeat(c.maxLength + 1), detail: c.maxLength });
      if (c.pattern) push(out, path, 'pattern', { value: nonMatching(c.pattern), detail: c.pattern });
    }

    if (NUMERIC.has(name)) {
      const integer = INTEGER.has(name) || !!c.integer;
      const step = (v: number) => (integer || Number.isInteger(v) ? 1 : 10 ** -(c.fraction ?? 2));
      const round = (v: number) => Number(v.toFixed(integer ? 0 : Math.max(c.fraction ?? 2, 2)));
      if (c.min !== undefined) push(out, path, 'min', { value: c.exclusiveMin ? c.min : round(c.min - step(c.min)), detail: c.min });
      if (c.max !== undefined) push(out, path, 'max', { value: c.exclusiveMax ? c.max : round(c.max + step(c.max)), detail: c.max });
    }
  }
}

function push(out: Violation[], path: JsonPath, rule: ViolationRule, extra: Partial<Violation>): void {
  out.push({ id: `${formatPath(path)}|${rule}`, path, rule, ...extra });
}

function listValues(values: Array<string | number | boolean>): string {
  const shown = values.slice(0, 5).map(String).join(', ');
  return values.length > 5 ? `${shown}, …` : shown;
}

/** A string that the pattern rejects, whether the validator does a full match (Java) or a search (Python). */
export function nonMatching(pattern: string): string {
  const candidates = ['!@#$%', 'invalid value', '0', ' ', ''];
  const src = pattern.replace(/\(\?P</g, '(?<');
  let search: RegExp | undefined;
  let full: RegExp | undefined;
  try {
    search = new RegExp(src);
    full = new RegExp(`^(?:${src})$`);
  } catch {
    return candidates[0];
  }
  return candidates.find((s) => !search.test(s)) ?? candidates.find((s) => !full.test(s)) ?? candidates[0];
}

/** `addresses[0].street` */
export function formatPath(path: JsonPath): string {
  let s = '';
  for (const p of path) s += typeof p === 'number' ? `[${p}]` : s ? `.${p}` : p;
  return s || '$';
}

/** A copy of `base` with the violation applied, or undefined when its path does not exist in `base`. */
export function applyViolation(base: unknown, v: Violation): { value: unknown } | undefined {
  if (v.path.length === 0) return v.remove ? undefined : { value: v.value };
  const copy = structuredClone(base);
  let cur: unknown = copy;
  for (const key of v.path.slice(0, -1)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  if (cur === null || typeof cur !== 'object') return undefined;
  const last = v.path[v.path.length - 1];
  if (Array.isArray(cur)) {
    if (typeof last !== 'number' || last >= cur.length) return undefined;
    if (v.remove) cur.splice(last, 1);
    else cur[last] = structuredClone(v.value);
  } else {
    if (typeof last !== 'string') return undefined;
    const obj = cur as Record<string, unknown>;
    if (v.remove) delete obj[last];
    else obj[last] = structuredClone(v.value);
  }
  return { value: copy };
}
