import { ANY, Constraints, FieldDef, NamingStyle, prim, TypeRef } from '../model';
import { Annotation, findClose, identOf, num, parseLiteral, splitTopLevel, str } from './text';

/* ------------------------------------------------------------------------ */
/* Angle-bracket generic types: Java, Kotlin, C#                             */
/* ------------------------------------------------------------------------ */

export interface TypeNode {
  name: string;
  args: TypeNode[];
  /** Number of trailing [] */
  array: number;
  nullable: boolean;
}

export function parseGenericType(raw: string): TypeNode {
  let s = raw
    .replace(/@[\w.:]+(\s*\([^)]*\))?\s*/g, '') // type-use annotations
    .replace(/\b(final|out|in|vararg)\s+/g, '')
    .replace(/^\?\s*(extends|super)\s+/, '')
    .trim();
  let nullable = false;
  let array = 0;
  for (;;) {
    if (s.endsWith('?')) {
      nullable = true;
      s = s.slice(0, -1).trim();
    } else if (s.endsWith('[]')) {
      array++;
      s = s.slice(0, -2).trim();
    } else if (s.endsWith('...')) {
      array++;
      s = s.slice(0, -3).trim();
    } else break;
  }
  if (s === '?' || s === '*') return { name: 'Object', args: [], array, nullable };
  const lt = s.indexOf('<');
  let name = s;
  let args: TypeNode[] = [];
  if (lt >= 0) {
    name = s.slice(0, lt).trim();
    const close = findClose(s, lt);
    args = splitTopLevel(s.slice(lt + 1, close), ',').map(parseGenericType);
  }
  // strip package/namespace: java.util.List -> List, but keep Map.Entry -> Entry
  name = name.slice(name.lastIndexOf('.') + 1).replace(/^global::/, '');
  return { name, args, array, nullable };
}

type Mapped = TypeRef | 'array' | 'map' | 'unwrap' | 'bytes';

const COMMON: Record<string, Mapped> = {};
const def = (names: string, m: Mapped) => names.split(/\s+/).forEach((n) => (COMMON[n] = m));

// JVM (Java + Kotlin)
def('String CharSequence StringBuilder StringBuffer', prim('string'));
def('char Character Char', prim('char'));
def('int Integer short Short byte Byte Int AtomicInteger UInt UShort UByte', prim('int'));
def('long Long BigInteger AtomicLong ULong', prim('long'));
def('float Float double Double Number', prim('float'));
def('BigDecimal', prim('decimal'));
def('boolean Boolean AtomicBoolean', prim('boolean'));
def('LocalDate', prim('date'));
def('LocalDateTime', prim('datetime', 'local'));
def('Date OffsetDateTime ZonedDateTime Instant Timestamp Calendar XMLGregorianCalendar', prim('datetime'));
def('LocalTime OffsetTime', prim('time'));
def('Duration Period', prim('duration'));
def('UUID', prim('uuid'));
def('URI URL', prim('url'));
def('InetAddress Inet4Address', prim('ip'));
def('Object Any JsonNode ObjectNode ArrayNode JsonObject JSONObject', ANY);
def('ByteArray', 'bytes');
def(
  'List Set Collection Iterable ArrayList LinkedList HashSet TreeSet LinkedHashSet SortedSet NavigableSet Queue Deque Stream Flux MutableList MutableSet MutableCollection Array EnumSet CopyOnWriteArrayList',
  'array',
);
def('Map HashMap LinkedHashMap TreeMap SortedMap NavigableMap ConcurrentHashMap MutableMap EnumMap MultiValueMap Properties', 'map');
def('Optional Mono JsonNullable Supplier Lazy ResponseEntity Nullable', 'unwrap');
def('IntArray ShortArray', { kind: 'array', of: prim('int') });
def('LongArray', { kind: 'array', of: prim('long') });
def('DoubleArray FloatArray', { kind: 'array', of: prim('float') });
def('BooleanArray', { kind: 'array', of: prim('boolean') });
def('OptionalInt', prim('int'));
def('OptionalLong', prim('long'));
def('OptionalDouble', prim('float'));

// C#
def('string', prim('string'));
def('Int32 Int16 sbyte uint ushort UInt32 UInt16 SByte', prim('int'));
def('Int64 ulong UInt64', prim('long'));
def('Single', prim('float'));
def('decimal Decimal', prim('decimal'));
def('bool', prim('boolean'));
def('DateTime DateTimeOffset', prim('datetime'));
def('DateOnly', prim('date'));
def('TimeOnly TimeSpan', prim('time'));
def('Guid', prim('uuid'));
def('Uri', prim('url'));
def('object dynamic JsonElement JObject JToken JsonDocument', ANY);
def(
  'IList ICollection IEnumerable IReadOnlyList IReadOnlyCollection ISet IReadOnlySet ImmutableList ImmutableArray ObservableCollection',
  'array',
);
def('Dictionary IDictionary IReadOnlyDictionary ImmutableDictionary SortedDictionary', 'map');

/** Whether the given type node, unwrapped, is a value that can never be null (int, bool...). */
export function isPrimitiveKeyword(node: TypeNode): boolean {
  return (
    !node.nullable &&
    node.array === 0 &&
    /^(int|long|short|byte|float|double|boolean|char|bool|decimal|uint|ulong|ushort|sbyte|DateTime|DateTimeOffset|DateOnly|TimeOnly|TimeSpan|Guid)$/.test(
      node.name,
    )
  );
}

export function mapGenericType(node: TypeNode, typeParams: Set<string> = new Set()): TypeRef {
  let base: TypeRef;
  const m = COMMON[node.name];
  if (node.array > 0 && /^(byte|Byte)$/.test(node.name)) {
    base = prim('bytes');
    return wrapArrays(base, node.array - 1);
  }
  if (typeParams.has(node.name)) base = ANY;
  else if (m === undefined) base = { kind: 'ref', name: node.name };
  else if (m === 'array') base = { kind: 'array', of: node.args[0] ? mapGenericType(node.args[0], typeParams) : ANY };
  else if (m === 'map')
    base = {
      kind: 'map',
      key: node.args[0] ? mapGenericType(node.args[0], typeParams) : prim('string'),
      value: node.args[1] ? mapGenericType(node.args[1], typeParams) : ANY,
    };
  else if (m === 'unwrap') base = node.args[0] ? mapGenericType(node.args[0], typeParams) : ANY;
  else if (m === 'bytes') base = prim('bytes');
  else base = m;
  return wrapArrays(base, node.array);
}

function wrapArrays(t: TypeRef, n: number): TypeRef {
  for (let i = 0; i < n; i++) t = { kind: 'array', of: t };
  return t;
}

export function isOptionalWrapper(node: TypeNode): boolean {
  return /^(Optional|JsonNullable|Nullable|OptionalInt|OptionalLong|OptionalDouble)$/.test(node.name);
}

/* ------------------------------------------------------------------------ */
/* Annotations / attributes / decorators -> constraints                       */
/* ------------------------------------------------------------------------ */

export interface AnnotationEffects {
  required?: boolean;
  optional?: boolean;
  ignore?: boolean;
  jsonName?: string;
  example?: unknown;
  /** Replaces the declared type (e.g. class-validator @IsEnum(Status) on a `string`). */
  type?: TypeRef;
}

export function isCollection(t: TypeRef): boolean {
  return t.kind === 'array' || t.kind === 'map';
}

const val = (a: Annotation, ...keys: string[]) => {
  for (const k of keys) if (a.args[k] !== undefined) return a.args[k];
  return undefined;
};

/**
 * Applies the meaning of well-known annotations to `c`. Covers Jakarta Bean
 * Validation, Hibernate Validator, Jackson/Gson/kotlinx, Swagger/OpenAPI,
 * .NET DataAnnotations/System.Text.Json/Newtonsoft and NestJS class-validator.
 */
export function applyAnnotations(anns: Annotation[], type: TypeRef, c: Constraints): AnnotationEffects {
  const fx: AnnotationEffects = {};
  const coll = isCollection(type);
  const setSize = (min?: number, max?: number) => {
    if (coll) {
      if (min !== undefined) c.minItems = min;
      if (max !== undefined) c.maxItems = max;
    } else {
      if (min !== undefined) c.minLength = min;
      if (max !== undefined) c.maxLength = max;
    }
  };
  for (const a of anns) {
    switch (a.name) {
      // --- presence -------------------------------------------------------
      case 'NotNull':
      case 'NonNull':
      case 'Nonnull':
      case 'Required':
      case 'IsDefined':
      case 'JsonRequired':
        fx.required = true;
        break;
      case 'NotBlank':
      case 'NotEmpty':
      case 'IsNotEmpty':
        fx.required = true;
        setSize(Math.max(1, (coll ? c.minItems : c.minLength) ?? 0), undefined);
        break;
      case 'ArrayNotEmpty':
        c.minItems = Math.max(1, c.minItems ?? 0);
        break;
      case 'IsOptional':
      case 'ApiPropertyOptional':
      case 'Nullable':
        fx.optional = true;
        break;
      // --- size -----------------------------------------------------------
      case 'Size':
      case 'Length':
        // Java: min/max named; class-validator: Length(min, max) positional
        setSize(num(val(a, 'min', '0')), num(val(a, 'max', '1')));
        break;
      case 'StringLength':
        c.maxLength = num(val(a, '0', 'maximumLength'));
        if (a.args.MinimumLength) c.minLength = num(a.args.MinimumLength);
        break;
      case 'MinLength':
        setSize(num(val(a, '0', 'value', 'length')), undefined);
        break;
      case 'MaxLength':
        setSize(undefined, num(val(a, '0', 'value', 'length')));
        break;
      case 'ArrayMinSize':
        c.minItems = num(a.args['0']);
        break;
      case 'ArrayMaxSize':
        c.maxItems = num(a.args['0']);
        break;
      // --- numbers --------------------------------------------------------
      case 'Min':
      case 'DecimalMin': {
        c.min = num(val(a, 'value', '0'));
        if (str(a.args.inclusive) === 'false' || a.args.inclusive === 'false') c.exclusiveMin = true;
        break;
      }
      case 'Max':
      case 'DecimalMax': {
        c.max = num(val(a, 'value', '0'));
        if (a.args.inclusive === 'false') c.exclusiveMax = true;
        break;
      }
      case 'Range': {
        // Hibernate @Range(min, max) ; .NET [Range(1, 10)] / [Range(typeof(decimal), "1", "10")]
        const shift = (a.args['0'] ?? '').startsWith('typeof') ? 1 : 0;
        const lo = num(val(a, 'min', 'minimum', String(shift)));
        const hi = num(val(a, 'max', 'maximum', String(shift + 1)));
        if (lo !== undefined) c.min = lo;
        if (hi !== undefined) c.max = hi;
        break;
      }
      case 'Positive':
      case 'IsPositive':
        c.min = 0;
        c.exclusiveMin = true;
        break;
      case 'PositiveOrZero':
        c.min = 0;
        break;
      case 'Negative':
      case 'IsNegative':
        c.max = 0;
        c.exclusiveMax = true;
        break;
      case 'NegativeOrZero':
        c.max = 0;
        break;
      case 'Digits': {
        const int = num(val(a, 'integer'));
        const frac = num(val(a, 'fraction'));
        if (int !== undefined) c.max = Math.min(c.max ?? Infinity, 10 ** int - 1);
        if (frac !== undefined) c.fraction = frac;
        break;
      }
      case 'IsInt':
        c.integer = true;
        break;
      // --- formats --------------------------------------------------------
      case 'Email':
      case 'EmailAddress':
      case 'IsEmail':
        c.format = 'email';
        break;
      case 'URL':
      case 'Url':
      case 'IsUrl':
      case 'IsURL':
        c.format = 'url';
        break;
      case 'UUID':
      case 'IsUUID':
        c.format = 'uuid';
        break;
      case 'CPF':
        c.format = 'cpf';
        break;
      case 'CNPJ':
        c.format = 'cnpj';
        break;
      case 'Phone':
      case 'IsPhoneNumber':
      case 'IsMobilePhone':
        c.format = 'phone';
        break;
      case 'CreditCard':
      case 'CreditCardNumber':
      case 'IsCreditCard':
        c.format = 'creditcard';
        break;
      case 'IsIP':
        c.format = 'ipv4';
        break;
      case 'IsAlpha':
        c.format = 'alpha';
        break;
      case 'IsAlphanumeric':
        c.format = 'alphanumeric';
        break;
      case 'IsNumberString':
        c.format = 'numeric';
        break;
      case 'IsDateString':
      case 'IsISO8601':
        c.format = 'datetime';
        break;
      case 'Pattern':
      case 'RegularExpression':
      case 'Matches': {
        const p = str(val(a, 'regexp', 'pattern', 'value', '0'));
        if (p) c.pattern = p;
        break;
      }
      case 'Past':
      case 'PastOrPresent':
        c.past = true;
        break;
      case 'Future':
      case 'FutureOrPresent':
        c.future = true;
        break;
      // --- naming / serialization -----------------------------------------
      case 'JsonProperty':
      case 'JsonPropertyName':
      case 'SerializedName':
      case 'SerialName':
      case 'JsonbProperty':
      case 'Expose': {
        const n = str(val(a, 'value', '0', 'PropertyName', 'name'));
        if (n) fx.jsonName = n;
        if (a.args.required === 'true' || a.args.Required === 'Required.Always') fx.required = true;
        break;
      }
      case 'JsonIgnore':
      case 'Exclude':
        if (a.args.Condition === undefined || /Always/.test(a.args.Condition)) fx.ignore = true;
        break;
      case 'JsonFormat': {
        const p = str(val(a, 'pattern'));
        if (p) c.datePattern = p;
        break;
      }
      // --- docs / examples ------------------------------------------------
      case 'Schema':
      case 'ApiModelProperty':
      case 'ApiProperty':
      case 'Parameter': {
        const ex = val(a, 'example');
        if (ex !== undefined) {
          const v = parseLiteral(ex);
          if (v !== undefined) fx.example = coerceExample(v, type);
        }
        if (a.args.required === 'true' || /REQUIRED/.test(a.args.requiredMode ?? '')) fx.required = true;
        if (a.args.required === 'false' || /NOT_REQUIRED/.test(a.args.requiredMode ?? '')) fx.optional = true;
        if (a.name === 'ApiProperty' && a.args.enum) {
          const e = identOf(a.args.enum);
          if (e) fx.type = type.kind === 'array' ? { kind: 'array', of: { kind: 'ref', name: e } } : { kind: 'ref', name: e };
        }
        const minL = num(a.args.minLength);
        const maxL = num(a.args.maxLength);
        if (minL !== undefined) c.minLength = minL;
        if (maxL !== undefined) c.maxLength = maxL;
        const mn = num(a.args.minimum);
        const mx = num(a.args.maximum);
        if (mn !== undefined) c.min = mn;
        if (mx !== undefined) c.max = mx;
        const pat = str(a.args.pattern);
        if (pat) c.pattern = pat;
        const allow = parseLiteral(a.args.allowableValues);
        if (Array.isArray(allow) && allow.length) {
          fx.type = { kind: 'literal', values: allow.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number') };
        }
        break;
      }
      case 'IsEnum': {
        const e = identOf(a.args['0']);
        if (e) fx.type = type.kind === 'array' ? { kind: 'array', of: { kind: 'ref', name: e } } : { kind: 'ref', name: e };
        break;
      }
      case 'IsIn': {
        const v = parseLiteral(a.args['0']);
        if (Array.isArray(v)) fx.type = { kind: 'literal', values: v.filter((x): x is string | number => x !== null && typeof x !== 'object') as Array<string | number> };
        break;
      }
      case 'Type': {
        // class-transformer @Type(() => Address)
        const e = identOf(a.args['0']);
        if (e && (type.kind === 'any' || (type.kind === 'array' && type.of.kind === 'any'))) {
          fx.type = type.kind === 'array' ? { kind: 'array', of: { kind: 'ref', name: e } } : { kind: 'ref', name: e };
        }
        break;
      }
      default:
        break;
    }
  }
  return fx;
}

function coerceExample(v: unknown, type: TypeRef): unknown {
  // Swagger examples are always strings in Java annotations: "42" for an int field.
  if (typeof v === 'string' && type.kind === 'primitive') {
    if (/^(int|long|float|decimal|number)$/.test(type.name) && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
    if (type.name === 'boolean' && /^(true|false)$/.test(v)) return v === 'true';
  }
  return v;
}

/** Builds a FieldDef from a name/type and its annotations; returns undefined when ignored. */
export function buildField(
  name: string,
  type: TypeRef,
  anns: Annotation[],
  baseOptional: boolean,
  explicitRequired = false,
): FieldDef | undefined {
  const constraints: Constraints = {};
  const fx = applyAnnotations(anns, type, constraints);
  if (fx.ignore) return undefined;
  const finalType = fx.type ?? type;
  let optional = baseOptional;
  if (fx.required || explicitRequired) optional = false;
  if (fx.optional) optional = true;
  const f: FieldDef = { name, type: finalType, optional, constraints };
  if (fx.jsonName) f.jsonName = fx.jsonName;
  if (fx.example !== undefined) f.example = fx.example;
  return f;
}

export function namingFromAnnotations(anns: Annotation[]): NamingStyle | undefined {
  for (const a of anns) {
    if (a.name === 'JsonNaming' || a.name === 'JsonNamingStrategy') {
      const v = a.args['0'] ?? a.args.value ?? '';
      if (/Snake/i.test(v)) return 'snake';
      if (/Kebab/i.test(v)) return 'kebab';
      if (/UpperCamel|Pascal/i.test(v)) return 'pascal';
      if (/LowerCamel/i.test(v)) return 'camel';
    }
  }
  return undefined;
}

const STEREOTYPES = new Set([
  'Service',
  'Component',
  'Controller',
  'RestController',
  'Repository',
  'Configuration',
  'SpringBootApplication',
  'Mapper',
  'Injectable',
  'Module',
  'Resolver',
  'ApiController',
  'Aspect',
  'ControllerAdvice',
  'RestControllerAdvice',
  'Entity' + 'Listener',
]);

export function looksLikeDto(name: string, anns: Annotation[], fieldCount: number): boolean {
  if (fieldCount === 0) return false;
  if (anns.some((a) => STEREOTYPES.has(a.name))) return false;
  return !/(Service|Controller|Repository|Impl|Config|Configuration|Application|Exception|Handler|Mapper|Utils?|Test|Tests|Spec|Factory|Builder|Provider|Module|Context|Middleware|Filter|Interceptor|Listener)$/.test(
    name,
  );
}
