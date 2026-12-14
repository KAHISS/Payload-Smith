import type { Faker } from '@faker-js/faker';
import { cnpj, cpf } from './brdocs';
import { Constraints } from './model';

/**
 * Field-name heuristics: `email` gets an e-mail, `cpf` a valid CPF, `price` a
 * money amount... Keys of 3 chars or less must match a whole word of the field
 * name; longer keys may appear anywhere in it (works for "dataNascimento").
 */

export interface NameInfo {
  words: string[];
  norm: string;
}

export function splitWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function nameInfo(name: string): NameInfo {
  const words = splitWords(name);
  return { words, norm: words.join('') };
}

/** A key starting with "=" must always match a whole word ("=month" doesn't match "monthlyIncome"). */
export function matches(info: NameInfo, keys: string[]): boolean {
  return keys.some((k) =>
    k.startsWith('=') ? info.words.includes(k.slice(1)) : k.length <= 3 ? info.words.includes(k) : info.norm.includes(k),
  );
}

export interface GenCtx {
  f: Faker;
  c: Constraints;
  locale: string;
  int: (min: number, max: number) => number;
}

type StrGen = (g: GenCtx) => string;

const pick = <T>(g: GenCtx, items: T[]): T => items[g.int(0, items.length - 1)];
const isPt = (g: GenCtx) => g.locale.startsWith('pt');

const BAIRROS = ['Centro', 'Jardim América', 'Vila Mariana', 'Boa Vista', 'Bela Vista', 'Liberdade', 'Moema', 'Copacabana', 'Savassi', 'Pinheiros', 'Batel', 'Meireles'];

function password(g: GenCtx): string {
  const len = Math.max(g.c.minLength ?? 0, Math.min(g.c.maxLength ?? 14, 14), 8);
  const core = g.f.internet.password({ length: Math.max(1, len - 3), memorable: false, pattern: /[A-Za-z0-9]/ });
  return `${core}A1!`.slice(0, g.c.maxLength ?? len);
}

function text(g: GenCtx): string {
  const max = g.c.maxLength ?? 160;
  if (max <= 30) return g.f.lorem.words(2);
  return max <= 120 ? g.f.lorem.sentence() : g.f.lorem.sentences(2);
}

const title = (g: GenCtx) => {
  const s = g.f.lorem.sentence({ min: 3, max: 6 }).replace(/\.$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Ordered: the first match wins, so specific rules come before generic ones. */
const STRING_RULES: Array<[string[], StrGen]> = [
  [['email', 'mail'], (g) => g.f.internet.email().toLowerCase()],
  [['password', 'senha', 'passwd', 'pwd', 'passphrase'], password],
  [['confirmpassword'], password],
  [['username', 'login', 'nickname', 'apelido', 'handle', 'usuario'], (g) => g.f.internet.username().toLowerCase()],
  [['firstname', 'primeironome', 'givenname', 'prenome'], (g) => g.f.person.firstName()],
  [['lastname', 'sobrenome', 'surname', 'familyname', 'ultimonome'], (g) => g.f.person.lastName()],
  [['middlename'], (g) => g.f.person.middleName()],
  [['brand', 'marca'], (g) => g.f.company.name().split(/[\s,]/)[0]],
  [['companyname', 'company', 'empresa', 'razaosocial', 'nomefantasia', 'organization', 'organisation', 'organizacao', 'employer', 'fornecedor', 'supplier', 'vendor', 'merchant', 'loja', 'store'], (g) => g.f.company.name()],
  [['productname', 'produto', 'product'], (g) => g.f.commerce.productName()],
  [['filename', 'arquivo', 'attachment', 'anexo'], (g) => g.f.system.fileName()],
  [['filepath', 'caminho', 'path', 'directory', 'diretorio'], (g) => g.f.system.filePath()],
  [['mimetype', 'contenttype'], (g) => g.f.system.mimeType()],
  [['countrycode'], (g) => g.f.location.countryCode()],
  [['country', 'pais', 'nationality', 'nacionalidade'], (g) => g.f.location.country()],
  [['statecode', 'uf'], (g) => g.f.location.state({ abbreviated: true })],
  [['state', 'estado', 'province', 'provincia', 'region', 'regiao'], (g) => g.f.location.state()],
  [['city', 'cidade', 'municipio', 'town', 'naturalidade'], (g) => g.f.location.city()],
  [['zipcode', 'zip', 'postalcode', 'postcode', 'cep'], (g) => g.f.location.zipCode()],
  [['neighborhood', 'neighbourhood', 'bairro', 'district', 'distrito'], (g) => (isPt(g) ? pick(g, BAIRROS) : g.f.location.county())],
  [['phone', 'telefone', 'celular', 'mobile', 'cellphone', 'whatsapp', 'fone', 'tel', 'fax', 'contactnumber'], (g) => g.f.phone.number()],
  [['cardnumber', 'creditcard', 'cartao', 'pan'], (g) => g.f.finance.creditCardNumber().replace(/-/g, '')],
  [['cvv', 'cvc', 'securitycode'], (g) => g.f.finance.creditCardCVV()],
  [['iban'], (g) => g.f.finance.iban()],
  [['bic', 'swift'], (g) => g.f.finance.bic()],
  [['accountnumber', 'numeroconta', 'conta'], (g) => g.f.finance.accountNumber()],
  [['agencia', 'routingnumber'], (g) => g.f.string.numeric(4)],
  [['pixkey', 'chavepix'], (g) => g.f.string.uuid()],
  [['cpf'], (g) => cpf(g.int, (g.c.maxLength ?? 11) >= 14)],
  [['cnpj'], (g) => cnpj(g.int, (g.c.maxLength ?? 14) >= 18)],
  [['rg'], (g) => g.f.string.numeric(9)],
  [['ssn'], (g) => `${g.f.string.numeric(3)}-${g.f.string.numeric(2)}-${g.f.string.numeric(4)}`],
  [['streetnumber', 'buildingnumber', 'housenumber', 'numero', 'number', 'num', 'nro'], (g) => g.f.location.buildingNumber()],
  [['complement', 'complemento', 'address2', 'addressline2', 'line2', 'apartment', 'apto', 'unit'], (g) => g.f.location.secondaryAddress()],
  [['streetname', 'street', 'rua', 'logradouro', 'avenue', 'avenida', 'addressline', 'address1', 'line1'], (g) => g.f.location.street()],
  [['address', 'endereco', 'morada'], (g) => g.f.location.streetAddress()],
  [['avatar', 'photo', 'foto', 'image', 'imagem', 'picture', 'thumbnail', 'thumb', 'logo', 'icon', 'banner', 'cover', 'capa'], (g) => g.f.image.url()],
  [['url', 'uri', 'website', 'site', 'link', 'homepage', 'href', 'endpoint', 'webhook', 'callback', 'redirect'], (g) => g.f.internet.url()],
  [['domain', 'dominio', 'hostname', 'host'], (g) => g.f.internet.domainName()],
  [['ipv6'], (g) => g.f.internet.ipv6()],
  [['ip', 'ipaddress', 'ipv4'], (g) => g.f.internet.ipv4()],
  [['macaddress', 'mac'], (g) => g.f.internet.mac()],
  [['useragent'], (g) => g.f.internet.userAgent()],
  [['hexcolor', 'colorhex', 'corhex'], (g) => g.f.color.rgb()],
  [['color', 'colour', 'cor'], (g) => g.f.color.human()],
  [['currency', 'moeda'], (g) => g.f.finance.currencyCode()],
  [['locale', 'language', 'idioma', 'lang'], (g) => pick(g, ['pt-BR', 'en-US', 'es-ES', 'fr-FR'])],
  [['timezone', 'fusohorario', 'tz'], (g) => g.f.location.timeZone()],
  [['jobtitle', 'cargo', 'profession', 'profissao', 'occupation', 'ocupacao', 'funcao'], (g) => g.f.person.jobTitle()],
  [['department', 'departamento', 'setor'], (g) => g.f.commerce.department()],
  [['gender', 'sexo', 'genero', 'sex'], (g) => g.f.person.sex()],
  [['token', 'apikey', 'secret', 'hash', 'signature', 'nonce', 'checksum', 'otp'], (g) => g.f.string.alphanumeric(32)],
  [['slug'], (g) => g.f.lorem.slug(3)],
  [['isbn'], (g) => g.f.commerce.isbn()],
  [['ean', 'barcode', 'codigodebarras', 'gtin'], (g) => g.f.string.numeric(13)],
  [['sku', 'code', 'codigo', 'ref', 'reference', 'referencia', 'protocol', 'protocolo'], (g) => g.f.string.alphanumeric({ length: 8, casing: 'upper' })],
  [['version', 'versao'], (g) => g.f.system.semver()],
  [['latitude', 'lat'], (g) => String(g.f.location.latitude())],
  [['longitude', 'lng', 'lon'], (g) => String(g.f.location.longitude())],
  [['title', 'titulo', 'subject', 'assunto', 'headline', 'heading', 'caption', 'legenda'], title],
  [
    [
      'description', 'descricao', 'summary', 'resumo', 'bio', 'about', 'sobre', 'comment', 'comentario', 'observacao',
      'observation', 'obs', 'note', 'notes', 'message', 'mensagem', 'content', 'conteudo', 'body', 'text', 'texto',
      'details', 'detalhes', 'reason', 'motivo', 'justificativa', 'feedback', 'review', 'answer', 'resposta', 'question', 'pergunta',
    ],
    text,
  ],
  [['tag', 'label', 'category', 'categoria', 'keyword', 'genre', 'tipo', 'type', 'kind'], (g) => g.f.lorem.word()],
  [['status', 'situacao'], (g) => pick(g, ['ACTIVE', 'INACTIVE', 'PENDING'])],
  [['role', 'perfil', 'papel'], (g) => pick(g, ['ADMIN', 'USER', 'MANAGER'])],
  [
    [
      'fullname', 'nomecompleto', 'displayname', 'name', 'nome', 'customer', 'cliente', 'author', 'autor', 'owner',
      'responsavel', 'contact', 'contato', 'recipient', 'destinatario', 'titular', 'holder', 'sender', 'remetente',
      'manager', 'gerente', 'employee', 'funcionario', 'student', 'aluno', 'patient', 'paciente', 'mother', 'mae', 'father', 'pai',
    ],
    (g) => g.f.person.fullName(),
  ],
  [['id', 'uuid', 'guid', 'identifier', 'key', 'externalid'], (g) => g.f.string.uuid()],
];

/** The last word is the strongest signal: "productId" is an id, not a product name. */
const STRING_SUFFIX_RULES: Array<[string[], StrGen]> = [
  [['id', 'uuid', 'guid'], (g) => g.f.string.uuid()],
  [['email', 'mail'], (g) => g.f.internet.email().toLowerCase()],
  [['code', 'codigo', 'sku'], (g) => g.f.string.alphanumeric({ length: 8, casing: 'upper' })],
  [['url', 'uri', 'link', 'href'], (g) => g.f.internet.url()],
  [['phone', 'telefone', 'celular', 'whatsapp'], (g) => g.f.phone.number()],
  [['token', 'hash', 'key'], (g) => g.f.string.alphanumeric(32)],
];

export function stringByName(info: NameInfo, g: GenCtx): string | undefined {
  const last = info.words[info.words.length - 1];
  const suffix = STRING_SUFFIX_RULES.find(([keys]) => keys.includes(last ?? ''));
  for (const [keys, gen] of suffix ? [suffix, ...STRING_RULES] : STRING_RULES) {
    if (matches(info, keys)) {
      try {
        return gen(g);
      } catch {
        return undefined; // some locales lack a dataset: fall back to default generation
      }
    }
  }
  return undefined;
}

/** [min, max, decimal places] */
export type NumRange = [number, number, number];

const NUMBER_RULES: Array<[string[], NumRange]> = [
  [['age', 'idade'], [18, 80, 0]],
  [['=year', 'ano', 'anos'], [1990, 2030, 0]],
  [['=month', 'mes'], [1, 12, 0]],
  [['dayofweek', 'diasemana'], [1, 7, 0]],
  [['=day', 'dia', 'dias', '=days'], [1, 28, 0]],
  [['=hour', 'hora', '=horas', '=hours'], [0, 23, 0]],
  [['=minute', '=minuto', '=minutes', '=minutos'], [0, 59, 0]],
  [['latitude', 'lat'], [-90, 90, 6]],
  [['longitude', 'lng', 'lon'], [-180, 180, 6]],
  [['percent', 'porcentagem', 'percentual', 'rate', 'taxa', 'discount', 'desconto', 'ratio', 'progress', 'progresso', 'interest', 'juros'], [0, 100, 2]],
  [
    [
      'price', 'preco', 'valor', 'value', 'amount', 'montante', 'total', 'cost', 'custo', 'salary', 'salario', 'balance', 'saldo',
      'fee', 'tarifa', 'payment', 'pagamento', 'revenue', 'receita', 'income', 'renda', 'budget', 'orcamento', 'subtotal', 'frete',
      'shipping', 'creditlimit', 'credito', 'debito', 'debit', 'money', 'dinheiro', 'wage', 'cash',
    ],
    [10, 5000, 2],
  ],
  [['rating', 'avaliacao', 'stars', 'estrelas', 'nota'], [1, 5, 0]],
  [['score', 'pontuacao', 'pontos', 'points'], [0, 100, 0]],
  [['quantity', 'qty', 'quantidade', 'qtd', 'qtde', 'count', 'stock', 'estoque', 'units', 'unidades', 'inventory'], [1, 100, 0]],
  [['weight', 'peso'], [1, 120, 2]],
  [['height', 'altura', 'width', 'largura', 'length', 'comprimento', 'depth', 'profundidade'], [10, 200, 0]],
  [['page', 'pagina'], [0, 10, 0]],
  [['pagesize', 'perpage', 'size', 'limit', 'tamanho', 'offset'], [10, 50, 0]],
  [['duration', 'duracao', 'seconds', 'segundos', 'timeout', 'ttl'], [1, 120, 0]],
  [['port', 'porta'], [1024, 65535, 0]],
  [['version', 'versao'], [1, 10, 0]],
  [['priority', 'prioridade', 'order', 'ordem', 'position', 'posicao', 'sequence', 'sequencia', 'rank', 'level', 'nivel'], [1, 10, 0]],
  [['installments', 'parcelas', 'parcela'], [1, 12, 0]],
  [['id', 'codigo', 'code', 'number', 'numero'], [1, 99999, 0]],
];

export function numberRangeByName(info: NameInfo): NumRange | undefined {
  const last = info.words[info.words.length - 1] ?? '';
  if (['id', 'code', 'codigo', 'number', 'numero', 'nr', 'no'].includes(last) && info.words.length > 1) return [1, 99999, 0];
  for (const [keys, range] of NUMBER_RULES) if (matches(info, keys)) return range;
  return undefined;
}

export type DateKind = 'birth' | 'past' | 'future' | 'recent';

const DATE_RULES: Array<[string[], DateKind]> = [
  [['birth', 'nascimento', 'dob', 'aniversario', 'nasc'], 'birth'],
  [['expir', 'expires', 'validade', 'vencimento', 'due', 'deadline', 'prazo', 'until', 'ate', 'scheduled', 'agendad', 'end', 'fim', 'termino', 'start', 'inicio', 'checkin', 'checkout', 'delivery', 'entrega', 'previsao'], 'future'],
  [['created', 'updated', 'modified', 'deleted', 'criado', 'criacao', 'atualizado', 'atualizacao', 'registered', 'cadastro', 'last', 'ultimo', 'ultima', 'emissao', 'issued', 'paid', 'pago', 'sent', 'enviado', 'admission', 'admissao', 'hired'], 'past'],
];

export function dateKindByName(info: NameInfo): DateKind | undefined {
  for (const [keys, kind] of DATE_RULES) if (matches(info, keys)) return kind;
  return undefined;
}

/** A plain `String` field whose name says it holds a date/time. */
export function temporalStringKind(info: NameInfo): 'date' | 'datetime' | 'time' | undefined {
  const last = info.words[info.words.length - 1];
  if (['at', 'timestamp', 'datetime', 'datahora', 'em'].includes(last ?? '') || info.norm.endsWith('datetime')) return 'datetime';
  if (['date', 'data', 'dt', 'birthday', 'nascimento', 'dob', 'aniversario', 'vencimento', 'validade'].some((k) => info.words.includes(k))) return 'date';
  if (['time', 'hora', 'horario'].includes(last ?? '')) return 'time';
  return undefined;
}
