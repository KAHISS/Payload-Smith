import { ANY, Constraints, emptyResult, FieldDef, NamingStyle, ParseResult, prim, TypeRef } from '../model';
import { identOf, indexOfTopLevel, num, parseArgs, parseLiteral, splitTopLevel, str, stripComments } from './text';

/**
 * Python models: Pydantic (v1/v2), SQLModel, dataclasses, attrs, TypedDict,
 * msgspec, Django Ninja schemas, marshmallow schemas and DRF serializers.
 */

interface LogicalLine {
  text: string;
  indent: number;
  line: number;
}

function logicalLines(code: string): LogicalLine[] {
  const raw = code.split('\n');
  const out: LogicalLine[] = [];
  let i = 0;
  while (i < raw.length) {
    const startLine = i;
    let text = raw[i];
    const indent = text.match(/^[ \t]*/)![0].replace(/\t/g, '    ').length;
    // join physical lines while brackets are open or line ends with "\"
    while (i + 1 < raw.length && (bracketBalance(text) > 0 || /\\\s*$/.test(text))) {
      text = text.replace(/\\\s*$/, '') + '\n' + raw[++i];
    }
    i++;
    if (text.trim()) out.push({ text: text.trim(), indent, line: startLine });
  }
  return out;
}

function bracketBalance(s: string): number {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const q = s.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      const end = s.indexOf(q, i + q.length);
      if (end < 0) return q.length === 3 ? 1 : d; // unterminated docstring keeps joining
      i = end + q.length - 1;
      continue;
    }
    if ('([{'.includes(c)) d++;
    else if (')]}'.includes(c)) d--;
  }
  return d;
}

const PY_TYPES: Record<string, TypeRef | 'array' | 'map' | 'unwrap' | 'optional' | 'literal' | 'union' | 'annotated'> = {
  str: prim('string'),
  String: prim('string'),
  SecretStr: prim('string'),
  constr: prim('string'),
  StrictStr: prim('string'),
  int: prim('int'),
  conint: prim('int'),
  StrictInt: prim('int'),
  PositiveInt: prim('int'),
  NegativeInt: prim('int'),
  NonNegativeInt: prim('int'),
  NonPositiveInt: prim('int'),
  float: prim('float'),
  confloat: prim('float'),
  StrictFloat: prim('float'),
  PositiveFloat: prim('float'),
  NegativeFloat: prim('float'),
  NonNegativeFloat: prim('float'),
  Decimal: prim('decimal'),
  condecimal: prim('decimal'),
  bool: prim('boolean'),
  StrictBool: prim('boolean'),
  date: prim('date'),
  PastDate: prim('date'),
  FutureDate: prim('date'),
  datetime: prim('datetime', 'local'),
  AwareDatetime: prim('datetime'),
  NaiveDatetime: prim('datetime', 'local'),
  PastDatetime: prim('datetime', 'local'),
  FutureDatetime: prim('datetime', 'local'),
  time: prim('time'),
  timedelta: prim('duration'),
  UUID: prim('uuid'),
  UUID1: prim('uuid'),
  UUID3: prim('uuid'),
  UUID4: prim('uuid'),
  UUID5: prim('uuid'),
  EmailStr: prim('email'),
  NameEmail: prim('email'),
  HttpUrl: prim('url'),
  AnyUrl: prim('url'),
  AnyHttpUrl: prim('url'),
  Url: prim('url'),
  FileUrl: prim('url'),
  IPvAnyAddress: prim('ip'),
  IPv4Address: prim('ip'),
  IPv6Address: prim('ip'),
  bytes: prim('bytes'),
  Base64Bytes: prim('bytes'),
  Base64Str: prim('bytes'),
  Any: ANY,
  object: ANY,
  Json: ANY,
  JsonValue: ANY,
  list: 'array',
  List: 'array',
  set: 'array',
  Set: 'array',
  frozenset: 'array',
  FrozenSet: 'array',
  tuple: 'array',
  Tuple: 'array',
  Sequence: 'array',
  MutableSequence: 'array',
  Iterable: 'array',
  Collection: 'array',
  conlist: 'array',
  conset: 'array',
  dict: 'map',
  Dict: 'map',
  Mapping: 'map',
  MutableMapping: 'map',
  DefaultDict: 'map',
  OrderedDict: 'map',
  Optional: 'optional',
  Union: 'union',
  Literal: 'literal',
  Annotated: 'annotated',
  Required: 'unwrap',
  NotRequired: 'optional',
  ReadOnly: 'unwrap',
  Final: 'unwrap',
  ClassVar: 'unwrap',
  Mapped: 'unwrap',
};

const CONSTRAINED: Record<string, Partial<Constraints>> = {
  PositiveInt: { min: 0, exclusiveMin: true },
  NegativeInt: { max: 0, exclusiveMax: true },
  NonNegativeInt: { min: 0 },
  NonPositiveInt: { max: 0 },
  PositiveFloat: { min: 0, exclusiveMin: true },
  NegativeFloat: { max: 0, exclusiveMax: true },
  NonNegativeFloat: { min: 0 },
  PastDate: { past: true },
  FutureDate: { future: true },
  PastDatetime: { past: true },
  FutureDatetime: { future: true },
};

interface PyType {
  type: TypeRef;
  optional: boolean;
  constraints: Constraints;
}

/** Parses a Python annotation such as `Optional[list[Item]]` or `Annotated[str, Field(max_length=5)]`. */
export function parsePyType(raw: string, c: Constraints = {}): PyType {
  const s = raw.trim().replace(/^["']|["']$/g, ''); // forward refs: "User"
  const alts = splitTopLevel(s, '|');
  if (alts.length > 1) return unionOf(alts.map((a) => parsePyType(a, c)), c);
  if (s === 'None') return { type: { kind: 'null' }, optional: true, constraints: c };
  const m = s.match(/^([\w.]+)\s*(?:\[([\s\S]*)\]|\(([\s\S]*)\))?$/);
  if (!m) return { type: ANY, optional: false, constraints: c };
  const name = m[1].slice(m[1].lastIndexOf('.') + 1);
  const args = m[2] !== undefined ? splitTopLevel(m[2], ',') : [];
  const kind = PY_TYPES[name];
  Object.assign(c, CONSTRAINED[name] ?? {});
  if (m[3] !== undefined) applyFieldArgs(parseArgs(m[3]), c); // constr(max_length=5), conint(gt=0)
  if (kind === undefined) return { type: { kind: 'ref', name }, optional: false, constraints: c };
  if (typeof kind === 'object') return { type: kind, optional: false, constraints: c };
  switch (kind) {
    case 'array': {
      let of: TypeRef = ANY;
      if (m[3] !== undefined) {
        const a = parseArgs(m[3]);
        if (a['0']) of = parsePyType(a['0']).type;
        if (a.item_type) of = parsePyType(a.item_type).type;
      } else if (args.length) {
        const items = args.filter((a) => a !== '...').map((a) => parsePyType(a).type);
        of = items.length === 1 ? items[0] : { kind: 'union', of: items };
      }
      return { type: { kind: 'array', of }, optional: false, constraints: c };
    }
    case 'map':
      return {
        type: { kind: 'map', key: args[0] ? parsePyType(args[0]).type : prim('string'), value: args[1] ? parsePyType(args[1]).type : ANY },
        optional: false,
        constraints: c,
      };
    case 'optional': {
      const inner = parsePyType(args[0] ?? 'Any', c);
      return { ...inner, optional: true };
    }
    case 'unwrap':
      return parsePyType(args[0] ?? 'Any', c);
    case 'union':
      return unionOf(args.map((a) => parsePyType(a, c)), c);
    case 'literal':
      return {
        type: { kind: 'literal', values: args.map((a) => parseLiteral(a)).filter((v): v is string | number | boolean => v !== undefined && v !== null && typeof v !== 'object') },
        optional: false,
        constraints: c,
      };
    case 'annotated': {
      const inner = parsePyType(args[0] ?? 'Any', c);
      for (const meta of args.slice(1)) {
        const fm = meta.match(/^(?:\w+\.)?(Field|Query|Body|Path|StringConstraints|conint|constr)\(([\s\S]*)\)$/);
        if (fm) applyFieldArgs(parseArgs(fm[2]), c);
      }
      return inner;
    }
  }
  return { type: ANY, optional: false, constraints: c };
}

function unionOf(parts: PyType[], c: Constraints): PyType {
  const nonNull = parts.filter((p) => p.type.kind !== 'null');
  const optional = nonNull.length !== parts.length || parts.some((p) => p.optional);
  if (nonNull.length === 1) return { type: nonNull[0].type, optional, constraints: c };
  return { type: { kind: 'union', of: nonNull.map((p) => p.type) }, optional, constraints: c };
}

/** Pydantic Field(...) / constr(...) / marshmallow validate kwargs. */
function applyFieldArgs(a: Record<string, string>, c: Constraints) {
  const n = (k: string) => num(a[k]);
  if (n('min_length') !== undefined) {
    c.minLength = n('min_length');
    c.minItems = n('min_length');
  }
  if (n('max_length') !== undefined) {
    c.maxLength = n('max_length');
    c.maxItems = n('max_length');
  }
  if (n('min_items') !== undefined) c.minItems = n('min_items');
  if (n('max_items') !== undefined) c.maxItems = n('max_items');
  if (n('ge') !== undefined) c.min = n('ge');
  if (n('gt') !== undefined) {
    c.min = n('gt');
    c.exclusiveMin = true;
  }
  if (n('le') !== undefined) c.max = n('le');
  if (n('lt') !== undefined) {
    c.max = n('lt');
    c.exclusiveMax = true;
  }
  if (n('min_value') !== undefined) c.min = n('min_value'); // DRF
  if (n('max_value') !== undefined) c.max = n('max_value');
  if (n('decimal_places') !== undefined) c.fraction = n('decimal_places');
  const p = str(a.pattern) ?? str(a.regex);
  if (p) c.pattern = p;
}

const MARSHMALLOW: Record<string, TypeRef | 'list' | 'nested' | 'dict'> = {
  Str: prim('string'),
  String: prim('string'),
  CharField: prim('string'),
  SlugField: prim('string'),
  RegexField: prim('string'),
  Email: prim('email'),
  EmailField: prim('email'),
  Int: prim('int'),
  Integer: prim('int'),
  IntegerField: prim('int'),
  Float: prim('float'),
  FloatField: prim('float'),
  Number: prim('float'),
  Decimal: prim('decimal'),
  DecimalField: prim('decimal'),
  Bool: prim('boolean'),
  Boolean: prim('boolean'),
  BooleanField: prim('boolean'),
  Date: prim('date'),
  DateField: prim('date'),
  DateTime: prim('datetime'),
  DateTimeField: prim('datetime'),
  NaiveDateTime: prim('datetime', 'local'),
  AwareDateTime: prim('datetime'),
  Time: prim('time'),
  TimeField: prim('time'),
  TimeDelta: prim('duration'),
  DurationField: prim('duration'),
  UUID: prim('uuid'),
  UUIDField: prim('uuid'),
  Url: prim('url'),
  URL: prim('url'),
  URLField: prim('url'),
  IP: prim('ip'),
  IPAddressField: prim('ip'),
  Raw: ANY,
  JSONField: ANY,
  Field: ANY,
  List: 'list',
  ListField: 'list',
  Nested: 'nested',
  Pluck: 'nested',
  Dict: 'dict',
  DictField: 'dict',
  Mapping: 'dict',
};

function marshmallowType(expr: string): { type: TypeRef; args: Record<string, string> } | undefined {
  const m = expr.match(/^(?:[\w.]*\.)?(\w+)\(([\s\S]*)\)$/);
  if (!m) return undefined;
  const kind = MARSHMALLOW[m[1]];
  const args = parseArgs(m[2]);
  if (kind === undefined) {
    // DRF nested serializer: address = AddressSerializer(many=True)
    if (/(Serializer|Schema)$/.test(m[1])) {
      const t: TypeRef = { kind: 'ref', name: m[1] };
      return { type: args.many === 'True' ? { kind: 'array', of: t } : t, args };
    }
    if (m[1] === 'ChoiceField' || m[1] === 'MultipleChoiceField') {
      const choices = parseLiteral(args.choices ?? args['0']);
      const values = Array.isArray(choices)
        ? choices.map((x) => (Array.isArray(x) ? x[0] : x)).filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
        : [];
      return { type: values.length ? { kind: 'literal', values } : prim('string'), args };
    }
    return undefined;
  }
  if (kind === 'list') {
    const inner = args.child ?? args['0'];
    return { type: { kind: 'array', of: inner ? marshmallowType(inner)?.type ?? ANY : ANY }, args };
  }
  if (kind === 'nested') {
    const target = (args['0'] ?? '').replace(/^["']|["']$/g, '').replace(/\(\)$/, '');
    const t: TypeRef = { kind: 'ref', name: identOf(target) ?? target };
    return { type: args.many === 'True' ? { kind: 'array', of: t } : t, args };
  }
  if (kind === 'dict') return { type: { kind: 'map', key: prim('string'), value: args.values ? marshmallowType(args.values)?.type ?? ANY : ANY }, args };
  return { type: kind, args };
}

function toEnumValues(lines: LogicalLine[], strEnum: boolean): Array<string | number> {
  const values: Array<string | number> = [];
  let idx = 0;
  for (const l of lines) {
    const m = l.text.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
    if (!m || m[1].startsWith('_')) continue;
    idx++;
    const rhs = m[2].trim();
    if (/^(?:enum\.)?auto\(\)$/.test(rhs)) {
      values.push(strEnum ? m[1].toLowerCase() : idx);
      continue;
    }
    const v = parseLiteral(rhs);
    if (typeof v === 'string' || typeof v === 'number') values.push(v);
    else if (Array.isArray(v) && (typeof v[0] === 'string' || typeof v[0] === 'number')) values.push(v[0]); // Django TextChoices: A = "a", "Label"
    else values.push(m[1]);
  }
  return values;
}

const ENUM_BASES = /\b(Enum|IntEnum|StrEnum|Flag|IntFlag|TextChoices|IntegerChoices|Choices)\b/;
const NON_DTO_BASES = /\b(Exception|Error|Protocol|ABC|TestCase|APIView|ViewSet|Generic\w*View|View|AppConfig|BaseSettings|Settings|Command|Router|Middleware)\s*$/;

export function parsePython(src: string): ParseResult {
  const code = stripComments(src, { line: ['#'], block: false });
  const lines = logicalLines(code);
  const res = emptyResult();

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // type aliases: Status = Literal["a", "b"] / Status: TypeAlias = ... / type Status = ...
    const alias = l.indent === 0 && l.text.match(/^(?:type\s+)?([A-Z]\w*)\s*(?::\s*TypeAlias\s*)?=\s*((?:Literal|Union|Optional|Annotated|list|List|dict|Dict)\[[\s\S]*\])$/);
    if (alias) {
      res.aliases.push({ name: alias[1], type: parsePyType(alias[2]).type, line: l.line });
      continue;
    }
    const cm = l.text.match(/^class\s+([A-Za-z_]\w*)\s*(?:\(([\s\S]*)\))?\s*:/);
    if (!cm) continue;
    const name = cm[1];
    const bases = splitTopLevel(cm[2] ?? '', ',').filter((b) => !/^\w+\s*=/.test(b) || /^total\s*=/.test(b));
    const kwargs = parseArgs(cm[2] ?? '');
    const decorators: string[] = [];
    for (let k = i - 1; k >= 0 && lines[k].indent === l.indent && lines[k].text.startsWith('@'); k--) decorators.push(lines[k].text);

    // class body = following lines indented deeper; fields are the ones at the first body indent
    const body: LogicalLine[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].indent > l.indent; j++) body.push(lines[j]);
    const bodyIndent = body[0]?.indent ?? 0;
    const direct = body.filter((b) => b.indent === bodyIndent);
    const endLine = body.length ? body[body.length - 1].line : l.line;

    if (bases.some((b) => ENUM_BASES.test(b))) {
      const strEnum = bases.some((b) => /\b(str|StrEnum|TextChoices)\b/.test(b));
      res.enums.push({ name, values: toEnumValues(direct, strEnum), line: l.line });
      continue;
    }

    let naming: NamingStyle | undefined;
    const bodyText = body.map((b) => b.text).join('\n');
    if (/alias_generator\s*=\s*(?:\w+\.)*to_camel\b/.test(bodyText) || /alias_generator\s*=\s*(?:\w+\.)*to_lower_camel/.test(bodyText) || /alias_generator\s*=\s*(?:\w+\.)*(?:camelize|camel)/.test(bodyText)) naming = 'camel';
    else if (/alias_generator\s*=\s*(?:\w+\.)*to_pascal/.test(bodyText)) naming = 'pascal';
    else if (/alias_generator\s*=\s*(?:\w+\.)*to_snake/.test(bodyText)) naming = 'snake';
    if (kwargs.rename === '"camel"' || kwargs.rename === "'camel'") naming = 'camel'; // msgspec

    const isTypedDict = bases.some((b) => /\bTypedDict\b/.test(b));
    const totalFalse = /^False$/.test(kwargs.total ?? '');
    const fields: FieldDef[] = [];
    let isMarshmallow = false;
    for (const b of direct) {
      const t = b.text;
      if (/^(def|async\s+def|class|@|return|pass|\.\.\.|if|for|"|')/.test(t)) continue;
      // annotated field: name: Type [= default]
      const fm = t.match(/^([A-Za-z_]\w*)\s*:\s*([\s\S]+)$/);
      if (fm) {
        if (fm[1] === 'model_config' || fm[1].startsWith('_')) continue;
        const eq = indexOfTopLevel(fm[2], '=');
        const annot = (eq >= 0 ? fm[2].slice(0, eq) : fm[2]).trim();
        if (/^(ClassVar|typing\.ClassVar)\b/.test(annot)) continue;
        const rhs = eq >= 0 ? fm[2].slice(eq + 1).trim() : undefined;
        const c: Constraints = {};
        const pt = parsePyType(annot, c);
        const f: FieldDef = { name: fm[1], type: pt.type, optional: pt.optional, constraints: c };
        if (isTypedDict && totalFalse) f.optional = true;
        if (rhs !== undefined) {
          const call = rhs.match(/^(?:\w+\.)?(Field|field|attr\.ib|attrib|Query|Body|Form|PrivateAttr|Column|mapped_column|Relationship)\(([\s\S]*)\)$/);
          if (call) {
            if (/^(PrivateAttr|Relationship)$/.test(call[1])) continue;
            const a = parseArgs(call[2]);
            applyFieldArgs(a, c);
            const first = a['0'] ?? a.default;
            const hasDefault = (first !== undefined && first !== '...') || a.default_factory !== undefined;
            if (hasDefault) f.optional = true;
            const alias = str(a.alias) ?? str(a.serialization_alias) ?? str(a.validation_alias);
            if (alias) f.jsonName = alias;
            if (a.exclude === 'True') continue;
            const ex = parseLiteral(a.examples);
            if (Array.isArray(ex) && ex.length) f.example = ex[0];
            else if (a.example !== undefined) f.example = parseLiteral(a.example);
          } else if (rhs !== '...') {
            f.optional = true; // plain default value
          }
        }
        // Pydantic's min_length/max_length mean item count on lists and characters on strings
        if (f.type.kind === 'array' || f.type.kind === 'map') {
          delete c.minLength;
          delete c.maxLength;
        } else {
          delete c.minItems;
          delete c.maxItems;
        }
        fields.push(f);
        continue;
      }
      // marshmallow / DRF: name = fields.Str(required=True)
      const am = t.match(/^([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/);
      if (am && !/^(model_config|Meta|class_config)$/.test(am[1])) {
        const mt = marshmallowType(am[2].trim());
        if (!mt) continue;
        isMarshmallow = true;
        const c: Constraints = {};
        applyFieldArgs(mt.args, c);
        const validate = mt.args.validate ?? mt.args.validators ?? '';
        const len = validate.match(/Length\(([^)]*)\)/);
        if (len) {
          const la = parseArgs(len[1]);
          if (la.min) c.minLength = num(la.min);
          if (la.max) c.maxLength = num(la.max);
        }
        const rng = validate.match(/Range\(([^)]*)\)/);
        if (rng) {
          const ra = parseArgs(rng[1]);
          if (ra.min) c.min = num(ra.min);
          if (ra.max) c.max = num(ra.max);
        }
        if (/Email\(/.test(validate)) c.format = 'email';
        const oneOf = validate.match(/OneOf\(([\s\S]*?\])/);
        let type = mt.type;
        if (oneOf) {
          const v = parseLiteral(oneOf[1]);
          if (Array.isArray(v)) type = { kind: 'literal', values: v.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number') };
        }
        if (mt.args.read_only === 'True' || mt.args.dump_only === 'True') continue;
        const required = mt.args.required === 'True' || (mt.args.required === undefined && /Serializer/.test(cm[2] ?? '') && mt.args.default === undefined && mt.args.allow_null !== 'True');
        const f: FieldDef = { name: am[1], type, optional: !required, constraints: c };
        const key = str(mt.args.data_key) ?? str(mt.args.source);
        if (key && mt.args.data_key) f.jsonName = key;
        fields.push(f);
      }
    }

    const extendsList = bases
      .map((b) => b.replace(/\[[\s\S]*\]$/, '').trim())
      .map((b) => b.slice(b.lastIndexOf('.') + 1))
      .filter((b) => /^[A-Za-z_]\w*$/.test(b) && !/^(BaseModel|SQLModel|TypedDict|Generic|object|Schema|Struct|Serializer|ModelSerializer|Model|NamedTuple|RootModel)$/.test(b));

    const isDataclass = decorators.some((d) => /dataclass|attr\.s|attrs\.define|define|frozen/.test(d));
    const isDto =
      fields.length > 0 &&
      !bases.some((b) => NON_DTO_BASES.test(b)) &&
      (isDataclass || isMarshmallow || bases.length > 0 || decorators.length > 0);

    const firstLine = decorators.length ? lines[i - decorators.length].line : l.line;
    res.models.push({ name, language: 'python', fields, extends: extendsList, naming, line: firstLine, endLine, isDto });
  }
  return res;
}

