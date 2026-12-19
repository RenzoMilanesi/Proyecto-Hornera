// Correr: npm test. Terceros de la factura libre (plan 095). Datos ficticios.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { abrirDb } from './db.ts';
import { crearApp } from './app.ts';

async function conApi(db: DatabaseSync, fn: (base: string) => Promise<void>) {
  const server = crearApp(db, '0.0.0').listen(0);
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}
const llamar = async (base: string, metodo: string, ruta: string, cuerpo?: unknown) => {
  const r = await fetch(`${base}/api/${ruta}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  return { status: r.status, body: await r.json() };
};
const EMPRESA = { razon_social: 'Empresa Ficticia SA', doc_tipo: 80, doc_nro: '30-71234567-1', condicion_iva: 'responsable_inscripto', domicilio: '' };

test('terceros: alta y edición validadas, sin repetir el documento de otro tercero ni de un propietario', async () => {
  const db = abrirDb(':memory:');
  db.exec(`INSERT INTO propietario(nombre, fiscal_doc_tipo, fiscal_doc_nro) VALUES ('Pérez, Ana', 80, '20111111112')`);
  await conApi(db, async (base) => {
    const alta = await llamar(base, 'POST', 'terceros', EMPRESA);
    assert.equal(alta.status, 200);
    assert.deepEqual(alta.body, { id: 1, razon_social: 'Empresa Ficticia SA', doc_tipo: 80, doc_nro: '30712345671', condicion_iva: 'responsable_inscripto', domicilio: null });

    const mal = async (cambio: object, mensaje: RegExp) => {
      const r = await llamar(base, 'POST', 'terceros', { ...EMPRESA, ...cambio });
      assert.equal(r.status, 400, JSON.stringify(cambio));
      assert.match(r.body.error, mensaje);
    };
    await mal({ doc_nro: '30712345672' }, /dígito verificador/);
    await mal({ doc_tipo: 96, doc_nro: '123456', condicion_iva: 'consumidor_final' }, /7 u 8 dígitos/);
    await mal({ doc_tipo: 96, doc_nro: '12345678', condicion_iva: 'monotributista' }, /con CUIT, no con DNI/);
    await mal({ razon_social: '  ' }, /razón social/);
    await mal({ doc_nro: '' }, /CUIT o DNI/);
    await mal({ condicion_iva: '' }, /condición/);
    await mal({ condicion_iva: 'otra' }, /condición/);
    await mal({ doc_tipo: 99 }, /CUIT o DNI/);
    await mal({ razon_social: 'Otra SA' }, /Ya hay un tercero con ese CUIT\/DNI: Empresa Ficticia SA/);
    await mal({ doc_nro: '20111111112' }, /es de Pérez, Ana: elegilo como propietario/);
    assert.equal((await llamar(base, 'GET', 'terceros')).body.length, 1);

    // Un consumidor final con DNI sí; la lista va por razón social.
    assert.equal((await llamar(base, 'POST', 'terceros', { razon_social: 'ana gómez', doc_tipo: 96, doc_nro: '22.222.222', condicion_iva: 'consumidor_final' })).status, 200);
    assert.deepEqual((await llamar(base, 'GET', 'terceros')).body.map((t: { razon_social: string }) => t.razon_social), ['ana gómez', 'Empresa Ficticia SA']);

    // Editar: cambia, queda auditado y puede conservar su propio documento.
    const edit = await llamar(base, 'PUT', 'terceros/1', { ...EMPRESA, domicilio: 'Calle Falsa 123' });
    assert.equal(edit.status, 200);
    assert.equal(edit.body.domicilio, 'Calle Falsa 123');
    assert.equal((await llamar(base, 'PUT', 'terceros/1', { ...EMPRESA, doc_tipo: 96, doc_nro: '22222222', condicion_iva: 'consumidor_final' })).status, 400);
    assert.equal((await llamar(base, 'PUT', 'terceros/9', EMPRESA)).status, 400);
    const audit = db.prepare(`SELECT accion, antes_json FROM auditoria WHERE tabla = 'tercero' AND registro_id = 1 ORDER BY id`).all() as { accion: string; antes_json: string | null }[];
    assert.deepEqual(audit.map((a) => a.accion), ['alta', 'modificacion']);
    assert.equal(JSON.parse(audit[1].antes_json!).domicilio, null);
  });
});
