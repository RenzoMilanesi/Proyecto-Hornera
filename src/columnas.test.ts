// Correr: npm test. Cabeceras estilo Excel de src/columnas.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excel } from './columnas.ts';

interface Fila { tipo: string; depto: string | null; importe: number }
const filas: Fila[] = [
  { tipo: 'adelanto', depto: 'B2', importe: 300 },
  { tipo: 'gasto_varios', depto: null, importe: 100 },
  { tipo: 'cobro', depto: 'A1', importe: 200 },
  { tipo: 'adelanto', depto: 'A1', importe: 50 },
];
const NOMBRES: Record<string, string> = { adelanto: 'Adelanto', gasto_varios: 'Gastos varios', cobro: 'Cobro' };
const [tipo, depto, importe, acciones] = excel<Fila>([
  { title: 'Tipo', dataIndex: 'tipo', filtrar: true, etiqueta: (v) => NOMBRES[String(v)] },
  { title: 'Depto', dataIndex: 'depto', filtrar: true },
  { title: 'Importe', dataIndex: 'importe' },
  { title: '', key: 'acciones' },
], filas);
const filtrar = (col: typeof tipo, elegidos: string[]) => filas.filter((f) => elegidos.some((v) => col.onFilter!(v, f)));
const ordenar = (col: typeof tipo) => [...filas].sort(col.sorter as (a: Fila, b: Fila) => number);

test('filtro: varios valores a la vez, opciones de los datos con su etiqueta y sin repetir', () => {
  assert.deepEqual(tipo.filters, [{ value: 'adelanto', text: 'Adelanto' }, { value: 'cobro', text: 'Cobro' }, { value: 'gasto_varios', text: 'Gastos varios' }]);
  assert.deepEqual(filtrar(tipo, ['adelanto', 'gasto_varios']).map((f) => f.importe), [300, 100, 50]);
});

test('filtro: el valor vacío se puede tildar', () => {
  assert.deepEqual(depto.filters?.map((o) => o.text), ['(vacío)', 'A1', 'B2']);
  assert.deepEqual(filtrar(depto, ['(vacío)']).map((f) => f.tipo), ['gasto_varios']);
});

test('filtro: la etiqueta también nombra el valor vacío', () => {
  const [col] = excel<Fila>([{ title: 'Depto', dataIndex: 'depto', filtrar: true, etiqueta: (v) => (v ?? 'INT') as string }], filas);
  assert.deepEqual(col.filters?.map((o) => o.text), ['A1', 'B2', 'INT']);
});

test('orden: números como números, texto alfabético con los vacíos al final; acciones sin orden ni filtro', () => {
  assert.deepEqual(ordenar(importe).map((f) => f.importe), [50, 100, 200, 300]);
  assert.deepEqual(ordenar(depto).map((f) => f.depto), ['A1', 'A1', 'B2', null]);
  assert.equal(importe.filters, undefined);
  assert.equal(acciones.sorter, undefined);
});
