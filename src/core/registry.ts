import { AliasDef, EnumDef, ModelDef, ParseResult, TypeRef } from './model';

/** All known types, merged from the current file and any workspace files needed to resolve references. */
export class Registry {
  readonly models = new Map<string, ModelDef>();
  readonly enums = new Map<string, EnumDef>();
  readonly aliases = new Map<string, AliasDef>();

  /** First definition wins, so the file being edited takes precedence over workspace lookups. */
  add(result: ParseResult): void {
    for (const m of result.models) if (!this.has(m.name)) this.models.set(m.name, m);
    for (const e of result.enums) if (!this.has(e.name)) this.enums.set(e.name, e);
    for (const a of result.aliases) if (!this.has(a.name)) this.aliases.set(a.name, a);
  }

  has(name: string): boolean {
    return this.models.has(name) || this.enums.has(name) || this.aliases.has(name);
  }

  /** Names reachable from `root` that are not defined yet. */
  missing(root: string): string[] {
    const missing = new Set<string>();
    const seen = new Set<string>();
    const visitType = (t: TypeRef) => {
      switch (t.kind) {
        case 'ref':
          visitName(t.name);
          break;
        case 'array':
          visitType(t.of);
          break;
        case 'map':
          visitType(t.key);
          visitType(t.value);
          break;
        case 'union':
          t.of.forEach(visitType);
          break;
        default:
          break;
      }
    };
    const visitName = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      const m = this.models.get(name);
      if (m) {
        m.extends.forEach(visitName);
        m.fields.forEach((f) => visitType(f.type));
        return;
      }
      const a = this.aliases.get(name);
      if (a) {
        visitType(a.type);
        return;
      }
      if (!this.enums.has(name)) missing.add(name);
    };
    visitName(root);
    return [...missing];
  }
}
