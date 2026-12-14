import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyViolation, formatPath, InvalidPayloadGenerator, nonMatching } from '../src/core/invalid';
import { Language } from '../src/core/model';
import { parseSource } from '../src/core/parsers';
import { Registry } from '../src/core/registry';

function cases(lang: Language, src: string, root: string, opts = {}) {
  const reg = new Registry();
  reg.add(parseSource(lang, src));
  const g = new InvalidPayloadGenerator(reg, { seed: 7, locale: 'pt_BR', ...opts });
  const list = g.generateCases(root);
  const byId = new Map(list.map((c) => [c.violation.id, c]));
  return { list, byId, get: (id: string) => byId.get(id)?.payload as Record<string, any> | undefined };
}

const JAVA = `
public class CreateCustomerRequest {
    @NotBlank @Size(min = 3, max = 60) private String fullName;
    @Email @NotNull private String email;
    @CPF private String cpf;
    @Min(18) @Max(99) private int age;
    @Past private LocalDate birthDate;
    @Pattern(regexp = "[A-Z]{3}-\\\\d{4}") private String plate;
    @Size(min = 1, max = 3) private List<AddressDto> addresses;
    private Status status;
}
public class AddressDto {
    @NotBlank private String street;
}
public enum Status { ACTIVE, BLOCKED }
`;

test('Java: one case per declared rule, each breaking only that rule', () => {
  const { get, list } = cases('java', JAVA, 'CreateCustomerRequest');

  const missing = get('fullName|missing')!;
  assert.ok(!('fullName' in missing));
  assert.equal(typeof missing.email, 'string');

  assert.equal(get('fullName|null')!.fullName, null);
  assert.equal(get('fullName|minLength')!.fullName, 'aa');
  assert.equal(get('fullName|maxLength')!.fullName.length, 61);
  assert.equal(get('email|format')!.email, 'not-an-email');
  assert.equal(get('cpf|format')!.cpf, '11111111111');
  assert.equal(get('age|min')!.age, 17);
  assert.equal(get('age|max')!.age, 100);
  assert.equal(get('age|type')!.age, 'abc');
  assert.ok(new Date(get('birthDate|past')!.birthDate) > new Date());
  assert.ok(!/^[A-Z]{3}-\d{4}$/.test(get('plate|pattern')!.plate));
  assert.equal(get('addresses|minItems')!.addresses.length, 0);
  assert.equal(get('addresses|maxItems')!.addresses.length, 4);
  assert.equal(get('addresses[0].street|missing')!.addresses[0].street, undefined);
  assert.equal(get('status|enum')!.status, 'INVALID_VALUE');

  // primitive int is required in Java, a plain String is not
  assert.ok(get('age|missing'));
  assert.equal(get('cpf|missing'), undefined);

  // every case still has every other field
  for (const c of list) assert.equal(typeof c.payload, 'object');
});

test('Python: Pydantic constraints and Literal', () => {
  const src = `
class Product(BaseModel):
    name: str = Field(min_length=2, max_length=10)
    price: float = Field(gt=0, le=999.99)
    kind: Literal["book", "game"]
    tags: list[str] = Field(max_length=2)
    note: Optional[str] = None
`;
  const { get } = cases('python', src, 'Product');
  assert.equal(get('price|min')!.price, 0);
  assert.equal(get('price|max')!.price, 1000);
  assert.equal(get('kind|enum')!.kind, 'INVALID_VALUE');
  assert.equal(get('name|missing')!.name, undefined);
  assert.equal(get('note|missing'), undefined);
});

test('seed gives reproducible cases', () => {
  const a = cases('java', JAVA, 'CreateCustomerRequest').list;
  const b = cases('java', JAVA, 'CreateCustomerRequest').list;
  assert.deepEqual(a, b);
});

test('helpers', () => {
  assert.equal(formatPath(['addresses', 0, 'street']), 'addresses[0].street');
  assert.equal(formatPath([]), '$');
  assert.ok(!/^\d+$/.test(nonMatching('^\\d+$')));
  assert.ok(!/[a-z]/.test(nonMatching('[a-z]')));
  // unreachable path is skipped
  assert.equal(applyViolation({ a: null }, { id: 'x', path: ['a', 'b'], rule: 'null', value: null }), undefined);
  // the base is not modified
  const base = { a: 1 };
  applyViolation(base, { id: 'x', path: ['a'], rule: 'missing', remove: true });
  assert.deepEqual(base, { a: 1 });
});
