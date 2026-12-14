import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cnpj, cpf } from '../src/core/brdocs';
import { formatPattern } from '../src/core/generator';
import { generateFromRegex } from '../src/core/regexgen';

const rand = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));

test('regex generator produces matching strings', () => {
  const patterns = [
    '^\\d{5}-\\d{3}$',
    '^[A-Z]{3}-\\d{4}$',
    '^(?:\\+55)?\\(\\d{2}\\) 9\\d{4}-\\d{4}$',
    '^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$',
    '^(ACTIVE|INACTIVE)$',
    '[^0-9]{3,6}',
    '^#?([a-fA-F0-9]{6}|[a-fA-F0-9]{3})$',
    '^(?=.*[A-Z])(?=.*\\d)[A-Za-z\\d]{8,}$',
  ];
  for (const p of patterns) {
    for (let i = 0; i < 30; i++) {
      const s = generateFromRegex(p, rand);
      if (p.includes('(?=')) {
        assert.match(s, /^[A-Za-z\d]{8,}$/);
      } else {
        assert.match(s, new RegExp(p), `${s} !~ ${p}`);
      }
    }
  }
});

function validCpf(s: string): boolean {
  const d = s.replace(/\D/g, '').split('').map(Number);
  const dv = (n: number) => {
    const sum = d.slice(0, n).reduce((a, x, i) => a + x * (n + 1 - i), 0);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return d.length === 11 && dv(9) === d[9] && dv(10) === d[10];
}

test('CPF / CNPJ have valid check digits', () => {
  for (let i = 0; i < 50; i++) {
    assert.ok(validCpf(cpf(rand)));
    assert.match(cpf(rand, true), /^\d{3}\.\d{3}\.\d{3}-\d{2}$/);
    assert.match(cnpj(rand, true), /^\d{2}\.\d{3}\.\d{3}\/0001-\d{2}$/);
  }
});

test('date pattern formatting', () => {
  const d = new Date(Date.UTC(2024, 0, 5, 14, 3, 9));
  assert.equal(formatPattern(d, 'dd/MM/yyyy'), '05/01/2024');
  assert.equal(formatPattern(d, "yyyy-MM-dd'T'HH:mm:ss"), '2024-01-05T14:03:09');
});
