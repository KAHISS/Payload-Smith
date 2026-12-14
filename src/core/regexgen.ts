/**
 * Generates a random string matching a (practical subset of a) regular
 * expression: literals, escapes (\d \w \s \. ...), classes with ranges and
 * negation, groups, alternation and quantifiers. Lookarounds and anchors are
 * ignored. Throws on syntax it does not understand so callers can fall back.
 */

type Node =
  | { t: 'seq'; items: Node[] }
  | { t: 'alt'; options: Node[] }
  | { t: 'set'; chars: string }
  | { t: 'rep'; node: Node; min: number; max: number }
  | { t: 'empty' };

const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const WORD = LOWER + UPPER + DIGITS + '_';
const PRINTABLE = LOWER + UPPER + DIGITS;
const PUNCT = ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

const MAX_OPEN_REPEAT = 4;

class Parser {
  i = 0;
  constructor(private s: string) {}

  parse(): Node {
    const n = this.alt();
    if (this.i < this.s.length) throw new Error(`Unexpected '${this.s[this.i]}'`);
    return n;
  }

  private alt(): Node {
    const options = [this.seq()];
    while (this.s[this.i] === '|') {
      this.i++;
      options.push(this.seq());
    }
    return options.length === 1 ? options[0] : { t: 'alt', options };
  }

  private seq(): Node {
    const items: Node[] = [];
    while (this.i < this.s.length && this.s[this.i] !== '|' && this.s[this.i] !== ')') {
      items.push(this.quant(this.atom()));
    }
    return { t: 'seq', items };
  }

  private quant(node: Node): Node {
    const c = this.s[this.i];
    let min: number;
    let max: number;
    if (c === '*') [min, max] = [0, MAX_OPEN_REPEAT];
    else if (c === '+') [min, max] = [1, MAX_OPEN_REPEAT];
    else if (c === '?') [min, max] = [0, 1];
    else if (c === '{') {
      const m = this.s.slice(this.i).match(/^\{(\d*)(,?)(\d*)\}/);
      if (!m) return node; // literal "{"
      min = m[1] ? Number(m[1]) : 0;
      max = m[3] ? Number(m[3]) : m[2] ? min + MAX_OPEN_REPEAT : min;
      this.i += m[0].length - 1;
    } else return node;
    this.i++;
    if (this.s[this.i] === '?' || this.s[this.i] === '+') this.i++; // lazy / possessive
    return this.quant({ t: 'rep', node, min, max });
  }

  private atom(): Node {
    const c = this.s[this.i++];
    switch (c) {
      case '(': {
        let lookaround = false;
        if (this.s[this.i] === '?') {
          const m = this.s.slice(this.i).match(/^\?(?::|=|!|<=|<!|<[A-Za-z]\w*>|P<[A-Za-z]\w*>|[imsx-]+:)/);
          if (!m) throw new Error('Unsupported group');
          lookaround = /^\?(=|!|<=|<!)/.test(m[0]);
          this.i += m[0].length;
        }
        const inner = this.alt();
        if (this.s[this.i] !== ')') throw new Error('Unclosed group');
        this.i++;
        return lookaround ? { t: 'empty' } : inner;
      }
      case '[':
        return this.cls();
      case '.':
        return { t: 'set', chars: PRINTABLE };
      case '^':
      case '$':
        return { t: 'empty' };
      case '\\':
        return this.escape(false) as Node;
      default:
        return { t: 'set', chars: c };
    }
  }

  private escape(inClass: boolean): Node | string {
    const c = this.s[this.i++];
    const set = (chars: string) => (inClass ? chars : ({ t: 'set', chars } as Node));
    switch (c) {
      case 'd':
        return set(DIGITS);
      case 'D':
        return set(LOWER);
      case 'w':
        return set(WORD);
      case 'W':
        return set('-.');
      case 's':
        return set(' ');
      case 'S':
        return set(PRINTABLE);
      case 'n':
        return set('\n');
      case 't':
        return set('\t');
      case 'b':
      case 'B':
      case 'A':
      case 'Z':
      case 'z':
        return inClass ? '' : { t: 'empty' };
      case 'u': {
        const hex = this.s.slice(this.i, this.i + 4);
        this.i += 4;
        return set(String.fromCharCode(parseInt(hex, 16)));
      }
      case 'p':
      case 'P': {
        // \p{L}, \p{Lu}... approximate with letters
        const m = this.s.slice(this.i).match(/^\{[^}]*\}/);
        if (m) this.i += m[0].length;
        return set(LOWER + UPPER);
      }
      default:
        if (c === undefined) throw new Error('Dangling escape');
        return set(c);
    }
  }

  private cls(): Node {
    let negate = false;
    if (this.s[this.i] === '^') {
      negate = true;
      this.i++;
    }
    let chars = '';
    let first = true;
    while (this.i < this.s.length && (this.s[this.i] !== ']' || first)) {
      first = false;
      let c = this.s[this.i++];
      if (c === '[' && this.s[this.i] === ':') {
        // POSIX [:alpha:]
        const m = this.s.slice(this.i).match(/^:(\w+):\]/);
        if (m) {
          this.i += m[0].length;
          chars += { alpha: LOWER + UPPER, digit: DIGITS, alnum: PRINTABLE, upper: UPPER, lower: LOWER, space: ' ' }[m[1]] ?? '';
          continue;
        }
      }
      if (c === '\\') {
        const e = this.escape(true) as string;
        if (e.length !== 1) {
          chars += e;
          continue;
        }
        c = e;
      }
      if (this.s[this.i] === '-' && this.s[this.i + 1] !== ']' && this.i + 1 < this.s.length) {
        this.i++;
        let to = this.s[this.i++];
        if (to === '\\') to = this.escape(true) as string;
        const a = c.charCodeAt(0);
        const b = to.charCodeAt(0);
        for (let k = a; k <= b && k - a < 500; k++) chars += String.fromCharCode(k);
      } else chars += c;
    }
    if (this.s[this.i] !== ']') throw new Error('Unclosed class');
    this.i++;
    if (negate) {
      const pool = PRINTABLE + PUNCT;
      chars = [...pool].filter((ch) => !chars.includes(ch)).join('');
    }
    if (!chars) throw new Error('Empty class');
    return { t: 'set', chars };
  }
}

export type Random = (min: number, max: number) => number;

export function generateFromRegex(pattern: string, randInt: Random): string {
  const node = new Parser(pattern).parse();
  const gen = (n: Node): string => {
    switch (n.t) {
      case 'empty':
        return '';
      case 'set':
        return n.chars[randInt(0, n.chars.length - 1)];
      case 'seq':
        return n.items.map(gen).join('');
      case 'alt':
        return gen(n.options[randInt(0, n.options.length - 1)]);
      case 'rep': {
        const count = randInt(n.min, n.max);
        let out = '';
        for (let k = 0; k < count; k++) out += gen(n.node);
        return out;
      }
    }
  };
  return gen(node);
}
