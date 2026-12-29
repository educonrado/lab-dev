import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStudentsCsv } from './csv.js';

test('parseStudentsCsv parses valid Spanish headers and preserves leading zeros', () => {
  const csv = [
    'correo,cedula,nombre',
    'ana@instituto.edu,0102030405,Ana Pérez',
    'luis@instituto.edu,0912345678,Luis Gómez',
  ].join('\n');

  const res = parseStudentsCsv(csv);
  assert.equal(res.valid.length, 2);
  assert.equal(res.errors.length, 0);
  assert.equal(res.valid[0].cedula, '0102030405');
  assert.equal(res.valid[0].email, 'ana@instituto.edu');
});

test('parseStudentsCsv rejects invalid emails and duplicates', () => {
  const csv = [
    'correo,cedula',
    'no-es-correo,123',
    'ok@test.edu,001',
    'ok@test.edu,002',
    'otro@test.edu,001',
  ].join('\n');

  const res = parseStudentsCsv(csv);
  assert.equal(res.valid.length, 1);
  assert.equal(res.errors.length, 3);
});
