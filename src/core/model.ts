/**
 * Language-agnostic description of a DTO / schema. Every parser turns source
 * code into these structures and the generator only ever looks at them.
 */

export type Language = 'java' | 'kotlin' | 'python' | 'typescript' | 'csharp' | 'go';

export type PrimitiveName =
  | 'string'
  | 'char'
  | 'int'
  | 'long'
  | 'float'
  | 'decimal'
  /** A number whose integer/float nature is unknown (TypeScript `number`). */
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'time'
  | 'duration'
  | 'uuid'
  | 'email'
  | 'url'
  | 'ip'
  | 'bytes';

export type TypeRef =
  /** `format: 'local'` = date-time without offset (Java LocalDateTime, naive Python datetime). */
  | { kind: 'primitive'; name: PrimitiveName; format?: 'local' }
  | { kind: 'array'; of: TypeRef }
  | { kind: 'map'; key: TypeRef; value: TypeRef }
  | { kind: 'ref'; name: string }
  | { kind: 'literal'; values: Array<string | number | boolean> }
  | { kind: 'union'; of: TypeRef[] }
  | { kind: 'null' }
  | { kind: 'any' };

/** Semantic string formats that are not distinct types in most languages. */
export type StringFormat =
  | 'email'
  | 'url'
  | 'uuid'
  | 'cpf'
  | 'cnpj'
  | 'phone'
  | 'date'
  | 'datetime'
  | 'ipv4'
  | 'ipv6'
  | 'creditcard'
  | 'hex'
  | 'alpha'
  | 'alphanumeric'
  | 'numeric';

export interface Constraints {
  min?: number;
  max?: number;
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
  integer?: boolean;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: StringFormat;
  past?: boolean;
  future?: boolean;
  /** Decimal places (Java @Digits(fraction), Pydantic decimal_places). */
  fraction?: number;
  /** Java @JsonFormat(pattern = "dd/MM/yyyy") style date pattern. */
  datePattern?: string;
}

export type NamingStyle = 'camel' | 'snake' | 'pascal' | 'kebab' | 'asis';

export interface FieldDef {
  /** Name as declared in source. */
  name: string;
  /** Explicit wire name (@JsonProperty, alias=, json:"..."), if any. */
  jsonName?: string;
  type: TypeRef;
  optional: boolean;
  constraints: Constraints;
  /** Example declared in source (@Schema(example), Field(examples=[...]), @ApiProperty). */
  example?: unknown;
}

export interface ModelDef {
  name: string;
  language: Language;
  fields: FieldDef[];
  /** Parent types whose fields are inherited. */
  extends: string[];
  /** Naming strategy declared on the type itself (e.g. Pydantic alias_generator, @JsonNaming). */
  naming?: NamingStyle;
  /** 0-based line of the declaration. */
  line: number;
  endLine: number;
  /** False for services/controllers etc.: still usable as a type, but no CodeLens. */
  isDto: boolean;
}

export interface EnumDef {
  name: string;
  values: Array<string | number>;
  line: number;
}

export interface AliasDef {
  name: string;
  type: TypeRef;
  line: number;
}

export interface ParseResult {
  models: ModelDef[];
  enums: EnumDef[];
  aliases: AliasDef[];
}

export function emptyResult(): ParseResult {
  return { models: [], enums: [], aliases: [] };
}

export const prim = (name: PrimitiveName, format?: 'local'): TypeRef =>
  format ? { kind: 'primitive', name, format } : { kind: 'primitive', name };
export const ANY: TypeRef = { kind: 'any' };
