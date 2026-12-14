import { base, de, en, es, Faker, fr, it, pt_BR, pt_PT } from '@faker-js/faker';
import { cnpj, cpf } from './brdocs';
import {
  dateKindByName,
  GenCtx,
  nameInfo,
  NameInfo,
  numberRangeByName,
  splitWords,
  stringByName,
  temporalStringKind,
} from './heuristics';
import { Constraints, FieldDef, ModelDef, NamingStyle, PrimitiveName, TypeRef } from './model';
import { generateFromRegex } from './regexgen';
import { Registry } from './registry';

export type OptionalMode = 'include' | 'omit' | 'random';
export type NamingOverride = 'auto' | 'camelCase' | 'snake_case' | 'PascalCase' | 'kebab-case';

export interface GeneratorOptions {
  locale: string;
  optionalFields: OptionalMode;
  naming: NamingOverride;
  arrayMin: number;
  arrayMax: number;
  maxDepth: number;
  seed?: number | null;
}

export const DEFAULT_OPTIONS: GeneratorOptions = {
  locale: 'en',
  optionalFields: 'include',
  naming: 'auto',
  arrayMin: 1,
  arrayMax: 3,
  maxDepth: 4,
  seed: null,
};

const LOCALES = { en, pt_BR, pt_PT, es, fr, de, it };

export function createFaker(locale: string): Faker {
  const def = LOCALES[locale as keyof typeof LOCALES] ?? en;
  return new Faker({ locale: def === en ? [en, base] : [def, en, base] });
}

const NAMING_OVERRIDE: Record<NamingOverride, NamingStyle | undefined> = {
  auto: undefined,
  camelCase: 'camel',
  snake_case: 'snake',
  PascalCase: 'pascal',
  'kebab-case': 'kebab',
};

export function applyNaming(name: string, style: NamingStyle): string {
  if (style === 'asis') return name;
  const w = splitWords(name);
  if (w.length === 0) return name;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  switch (style) {
    case 'camel':
      return w[0] + w.slice(1).map(cap).join('');
    case 'pascal':
      return w.map(cap).join('');
    case 'snake':
      return w.join('_');
    case 'kebab':
      return w.join('-');
  }
}

export interface Ctx {
  /** Field (or parent field, for array items) name used for heuristics. */
  info: NameInfo;
  c: Constraints;
  depth: number;
  stack: string[];
}

/** Turns a model from the registry into a JS value full of realistic fake data. */
export class PayloadGenerator {
  readonly faker: Faker;
  /** Referenced types that could not be found (generated as `{}`). */
  readonly unresolved = new Set<string>();
  protected readonly opts: GeneratorOptions;

  constructor(
    protected readonly registry: Registry,
    options: Partial<GeneratorOptions> = {},
  ) {
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.faker = createFaker(this.opts.locale);
    if (this.opts.seed !== null && this.opts.seed !== undefined) this.faker.seed(this.opts.seed);
  }

  generate(typeName: string): unknown {
    return this.genRef(typeName, { info: nameInfo(typeName), c: {}, depth: 0, stack: [] }, true);
  }

  generateMany(typeName: string, count: number): unknown[] {
    return Array.from({ length: count }, () => this.generate(typeName));
  }

  protected int = (min: number, max: number): number => {
    if (max < min) [min, max] = [max, min];
    return this.faker.number.int({ min: Math.ceil(min), max: Math.floor(max) });
  };

  private g(ctx: Ctx): GenCtx {
    return { f: this.faker, c: ctx.c, locale: this.opts.locale, int: this.int };
  }

  /* ---------------------------------------------------------------- models */

  /** Fields including inherited ones; a subclass redefinition replaces the parent's. */
  protected allFields(model: ModelDef, seen = new Set<string>()): { fields: FieldDef[]; naming?: NamingStyle } {
    seen.add(model.name);
    const byName = new Map<string, FieldDef>();
    let naming = model.naming;
    for (const p of model.extends) {
      const parent = this.registry.models.get(p);
      if (!parent) {
        if (!this.registry.has(p)) this.unresolved.add(p);
        continue;
      }
      if (seen.has(p)) continue;
      const inherited = this.allFields(parent, seen);
      inherited.fields.forEach((f) => byName.set(f.name, f));
      naming ??= inherited.naming;
    }
    model.fields.forEach((f) => byName.set(f.name, f));
    return { fields: [...byName.values()], naming };
  }

  private genModel(model: ModelDef, ctx: Ctx): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const { fields, naming } = this.allFields(model);
    const style = this.keyStyle(naming);
    const stack = [...ctx.stack, model.name];
    for (const f of fields) {
      if (f.optional) {
        if (this.opts.optionalFields === 'omit') continue;
        if (this.opts.optionalFields === 'random' && this.faker.datatype.boolean()) continue;
      }
      const key = f.jsonName ?? applyNaming(f.name, style);
      out[key] = f.example !== undefined ? f.example : this.genType(f.type, { info: nameInfo(f.name), c: f.constraints, depth: ctx.depth + 1, stack });
    }
    return out;
  }

  /** JSON key style for a model: the user's override, else what the source declares. */
  protected keyStyle(naming: NamingStyle | undefined): NamingStyle {
    return NAMING_OVERRIDE[this.opts.naming] ?? naming ?? 'asis';
  }

  private genRef(name: string, ctx: Ctx, root = false): unknown {
    const model = this.registry.models.get(name);
    if (model) {
      if (!root && (ctx.depth > this.opts.maxDepth || ctx.stack.includes(name))) return null;
      return this.genModel(model, ctx);
    }
    const e = this.registry.enums.get(name);
    if (e) return e.values.length ? e.values[this.int(0, e.values.length - 1)] : null;
    const alias = this.registry.aliases.get(name);
    if (alias && !ctx.stack.includes(`alias:${name}`)) {
      return this.genType(alias.type, { ...ctx, stack: [...ctx.stack, `alias:${name}`] });
    }
    this.unresolved.add(name);
    return {};
  }

  /** Whether generating this type would immediately hit the depth / cycle limit. */
  protected wouldStop(t: TypeRef, ctx: Ctx): boolean {
    if (t.kind !== 'ref' || !this.registry.models.has(t.name)) return false;
    return ctx.depth > this.opts.maxDepth || ctx.stack.includes(t.name);
  }

  /* ----------------------------------------------------------------- types */

  protected genType(t: TypeRef, ctx: Ctx): unknown {
    switch (t.kind) {
      case 'primitive':
        return this.genPrimitive(t.name, t.format, ctx);
      case 'ref':
        return this.genRef(t.name, ctx);
      case 'literal':
        return t.values.length ? t.values[this.int(0, t.values.length - 1)] : null;
      case 'union': {
        const opts = t.of.filter((x) => x.kind !== 'null');
        return opts.length ? this.genType(opts[this.int(0, opts.length - 1)], ctx) : null;
      }
      case 'null':
        return null;
      case 'any':
        return this.faker.lorem.word();
      case 'array': {
        if (this.wouldStop(t.of, ctx)) return [];
        const min = Math.max(ctx.c.minItems ?? this.opts.arrayMin, 0);
        let max = Math.max(this.opts.arrayMax, min);
        if (ctx.c.maxItems !== undefined) max = Math.min(max, ctx.c.maxItems);
        const n = this.int(Math.min(min, max), max);
        const itemCtx = this.itemCtx(t.of, ctx);
        const items: unknown[] = [];
        for (let i = 0; i < n; i++) items.push(this.genType(t.of, itemCtx));
        // literal/enum arrays: avoid duplicates
        return t.of.kind === 'literal' || (t.of.kind === 'ref' && this.registry.enums.has(t.of.name)) ? [...new Set(items)] : items;
      }
      case 'map': {
        if (this.wouldStop(t.value, ctx)) return {};
        const out: Record<string, unknown> = {};
        const n = this.int(1, 2);
        for (let i = 0; i < n; i++) {
          const k = t.key.kind === 'primitive' && t.key.name === 'string' ? this.faker.lorem.word() : this.genType(t.key, { ...ctx, c: {} });
          out[String(k)] = this.genType(t.value, { ...ctx, c: {} });
        }
        return out;
      }
    }
  }

  /** Context for the items of a list: constraints like @Email / Field(max_length) on a list of strings describe the items. */
  protected itemCtx(of: TypeRef, ctx: Ctx): Ctx {
    if (of.kind !== 'primitive') return { ...ctx, c: {} };
    const { format, pattern, minLength, maxLength, min, max } = ctx.c;
    return { ...ctx, c: { format, pattern, minLength, maxLength, min, max } };
  }

  private genPrimitive(name: PrimitiveName, format: 'local' | undefined, ctx: Ctx): unknown {
    switch (name) {
      case 'string':
        return this.genString(ctx);
      case 'char':
        return this.faker.string.alpha(1);
      case 'email':
        return this.fit(this.faker.internet.email().toLowerCase(), ctx.c);
      case 'url':
        return this.faker.internet.url();
      case 'uuid':
        return this.faker.string.uuid();
      case 'ip':
        return this.faker.internet.ipv4();
      case 'bytes':
        return Buffer.from(this.faker.string.alphanumeric(16)).toString('base64');
      case 'boolean':
        return this.faker.datatype.boolean();
      case 'duration':
        return `PT${this.int(1, 23)}H${this.int(0, 59)}M`;
      case 'int':
      case 'long':
        return this.genNumber(ctx, true);
      case 'float':
      case 'decimal':
        return this.genNumber(ctx, false);
      case 'number': {
        const r = numberRangeByName(ctx.info);
        const fractional = (r && r[2] > 0) || (ctx.c.fraction ?? 0) > 0 || [ctx.c.min, ctx.c.max].some((x) => x !== undefined && !Number.isInteger(x));
        return this.genNumber(ctx, !fractional || !!ctx.c.integer);
      }
      case 'date':
      case 'datetime':
      case 'time':
        return this.genTemporal(name, format, ctx);
    }
  }

  /* --------------------------------------------------------------- strings */

  private genString(ctx: Ctx): string {
    const c = ctx.c;
    if (c.pattern) {
      try {
        return generateFromRegex(c.pattern, this.int);
      } catch {
        /* unsupported regex: fall through */
      }
    }
    const fmt = this.byFormat(ctx);
    if (fmt !== undefined) return fmt;
    const temporal = temporalStringKind(ctx.info);
    if (temporal && !c.maxLength) return this.genTemporal(temporal, temporal === 'datetime' ? undefined : 'local', ctx);
    const byName = stringByName(ctx.info, this.g(ctx));
    if (byName !== undefined) return this.fit(byName, c);
    const max = c.maxLength ?? 24;
    if (max < 6) return this.faker.string.alpha({ length: Math.max(c.minLength ?? 1, Math.min(max, 3)), casing: 'upper' });
    return this.fit(this.faker.lorem.words(this.int(1, 3)), c);
  }

  private byFormat(ctx: Ctx): string | undefined {
    const c = ctx.c;
    const len = () => this.int(c.minLength ?? Math.min(8, c.maxLength ?? 8), c.maxLength ?? Math.max(8, c.minLength ?? 8));
    switch (c.format) {
      case 'email':
        return this.fit(this.faker.internet.email().toLowerCase(), c);
      case 'url':
        return this.faker.internet.url();
      case 'uuid':
        return this.faker.string.uuid();
      case 'cpf':
        return cpf(this.int, (c.maxLength ?? 11) >= 14);
      case 'cnpj':
        return cnpj(this.int, (c.maxLength ?? 14) >= 18);
      case 'phone':
        // E.164, which every phone validator accepts
        return this.opts.locale.startsWith('pt_BR')
          ? `+55${this.int(11, 99)}9${this.faker.string.numeric(8)}`
          : `+1${this.int(201, 989)}${this.faker.string.numeric(7)}`;
      case 'creditcard':
        return this.faker.finance.creditCardNumber().replace(/-/g, '');
      case 'ipv4':
        return this.faker.internet.ipv4();
      case 'ipv6':
        return this.faker.internet.ipv6();
      case 'date':
        return this.genTemporal('date', 'local', ctx);
      case 'datetime':
        return this.genTemporal('datetime', undefined, ctx);
      case 'hex':
        return this.faker.string.hexadecimal({ length: len(), prefix: '' });
      case 'alpha':
        return this.faker.string.alpha(len());
      case 'alphanumeric':
        return this.faker.string.alphanumeric(len());
      case 'numeric':
        return this.faker.string.numeric(len());
      default:
        return undefined;
    }
  }

  /** Truncates / pads a string to honour min/max length. */
  private fit(s: string, c: Constraints): string {
    let out = s;
    if (c.maxLength !== undefined && out.length > c.maxLength) out = out.slice(0, c.maxLength).trimEnd();
    if (c.minLength !== undefined && out.length < c.minLength) {
      while (out.length < c.minLength) out += (out ? ' ' : '') + this.faker.lorem.word();
      if (c.maxLength !== undefined) out = out.slice(0, c.maxLength);
      out = out.slice(0, Math.max(c.minLength, Math.min(out.length, c.maxLength ?? out.length)));
    }
    return out;
  }

  /* --------------------------------------------------------------- numbers */

  private genNumber(ctx: Ctx, integer: boolean): number {
    const c = ctx.c;
    const step = integer ? 1 : 1 / 10 ** (c.fraction ?? 2);
    let cMin = c.min;
    let cMax = c.max;
    if (cMin !== undefined && c.exclusiveMin) cMin += step;
    if (cMax !== undefined && c.exclusiveMax) cMax -= step;
    const r = numberRangeByName(ctx.info);
    let lo = r?.[0] ?? (integer ? 1 : 1);
    let hi = r?.[1] ?? 1000;
    const decimals = integer ? 0 : (c.fraction ?? (r && r[2] > 0 ? r[2] : 2));
    // intersect the heuristic range with the declared constraints
    if (cMin !== undefined) lo = Math.max(lo, cMin);
    if (cMax !== undefined) hi = Math.min(hi, cMax);
    if (lo > hi) {
      lo = cMin ?? (cMax !== undefined ? cMax - 100 : lo);
      hi = cMax ?? lo + 1000;
    }
    if (integer) return this.int(lo, hi);
    const v = this.faker.number.float({ min: lo, max: hi, fractionDigits: decimals });
    return Number(v.toFixed(decimals));
  }

  /* ----------------------------------------------------------------- dates */

  protected genTemporal(kind: 'date' | 'datetime' | 'time', format: 'local' | undefined, ctx: Ctx): string {
    const c = ctx.c;
    const f = this.faker;
    const byName = dateKindByName(ctx.info);
    let d: Date;
    if (byName === 'birth' && !c.future) d = f.date.birthdate({ min: 18, max: 80, mode: 'age' });
    else if (c.past || (!c.future && byName === 'past')) d = f.date.past({ years: 2 });
    else if (c.future || byName === 'future') d = f.date.soon({ days: 365 });
    else d = f.date.recent({ days: 180 });
    d.setUTCMilliseconds(0);
    if (c.datePattern) return formatPattern(d, c.datePattern);
    const iso = d.toISOString();
    if (kind === 'date') return iso.slice(0, 10);
    if (kind === 'time') return iso.slice(11, 19);
    return format === 'local' ? iso.slice(0, 19) : iso.replace('.000Z', 'Z');
  }
}

/** Formats with a Java/DateTimeFormatter-style pattern (yyyy-MM-dd HH:mm:ss). */
export function formatPattern(d: Date, pattern: string): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  const tokens: Record<string, () => string> = {
    yyyy: () => String(d.getUTCFullYear()),
    uuuu: () => String(d.getUTCFullYear()),
    yy: () => String(d.getUTCFullYear()).slice(-2),
    MM: () => p2(d.getUTCMonth() + 1),
    dd: () => p2(d.getUTCDate()),
    HH: () => p2(d.getUTCHours()),
    hh: () => p2(d.getUTCHours() % 12 || 12),
    mm: () => p2(d.getUTCMinutes()),
    ss: () => p2(d.getUTCSeconds()),
    SSS: () => String(d.getUTCMilliseconds()).padStart(3, '0'),
    XXX: () => 'Z',
    Z: () => '+0000',
    a: () => (d.getUTCHours() < 12 ? 'AM' : 'PM'),
  };
  return pattern.replace(/'([^']*)'|yyyy|uuuu|yy|MM|dd|HH|hh|mm|ss|SSS|XXX|Z|a/g, (m, lit: string | undefined) =>
    lit !== undefined ? lit : (tokens[m]?.() ?? m),
  );
}
