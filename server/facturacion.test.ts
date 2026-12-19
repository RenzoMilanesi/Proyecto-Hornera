// Correr: npm test. ARCA es un fetch falso: nada sale a la red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import forge from 'node-forge';
import { abrirDb } from './db.ts';
import { crearApp } from './app.ts';
import { hoyLocal, type Fetch } from './cotizacion.ts';
import { listarTransferencias } from './liquidacion/pagos.ts';
import { propuesta } from './facturacion.ts';
import { hojaDepto } from './liquidacion/hoja.ts';
import { listarAuditoria } from './auditoria.ts';
import { calcularAvisos } from './avisos.ts';

const json = { 'Content-Type': 'application/json' };
const restarDias = (dias: number) => new Date(Date.parse(`${hoyLocal()}T00:00:00Z`) - dias * 86_400_000).toISOString().slice(0, 10);
const arca = (iso: string) => iso.replaceAll('-', '');
const entre = (xml: string, tag: string) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];

function certificado(cuit: string) {
  const par = forge.pki.rsa.generateKeyPair(1024);
  const c = forge.pki.createCertificate();
  c.publicKey = par.publicKey;
  c.validity.notBefore = new Date(Date.now() - 86_400_000);
  c.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  const sujeto = [{ name: 'commonName', value: 'hornera' }, { name: 'serialNumber', value: `CUIT ${cuit}` }];
  c.setSubject(sujeto);
  c.setIssuer(sujeto);
  c.sign(par.privateKey, forge.md.sha256.create());
  return { crt: forge.pki.certificateToPem(c), key: forge.pki.privateKeyToPem(par.privateKey) };
}
const CERT = certificado('20111111112');

// ARCA falso: `estado` decide qué contesta cada método; `pedidos` guarda los FECAESolicitar.
function arcaFalso() {
  const estado = { ultimo: 7, fechaUltimo: restarDias(20), cae: 'ok' as 'ok' | 'rechazo' | 'timeout' | 'cortada', sinRedUltimo: false };
  const pedidos: string[] = [];
  const fetchArca = (async (url: string, init: RequestInit) => {
    if (url.includes('wsaa')) {
      const expira = new Date(Date.now() + 12 * 3_600_000).toISOString();
      const ta = `<loginTicketResponse><token>TK</token><sign>SG</sign><expirationTime>${expira}</expirationTime></loginTicketResponse>`;
      return new Response(`<r><loginCmsReturn>${ta.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</loginCmsReturn></r>`);
    }
    const accion = String((init.headers as Record<string, string>).SOAPAction);
    if (accion.endsWith('FECompUltimoAutorizado') && estado.sinRedUltimo) throw new TypeError('fetch failed');
    if (accion.endsWith('FECompUltimoAutorizado')) return new Response(`<r><CbteNro>${estado.ultimo}</CbteNro></r>`);
    if (accion.endsWith('FECompConsultar')) return new Response(`<r><CbteFch>${arca(estado.fechaUltimo)}</CbteFch></r>`);
    pedidos.push(String(init.body));
    if (estado.cae === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    // Llegaron los encabezados y se cortó el cuerpo: ARCA ya procesó el pedido.
    if (estado.cae === 'cortada') return { ok: true, status: 200, text: () => Promise.reject(new TypeError('terminated')) } as unknown as Response;
    if (estado.cae === 'rechazo') return new Response('<r><Resultado>R</Resultado><Err><Code>600</Code><Msg>ValidacionDeToken: token vencido</Msg></Err></r>');
    const n = entre(String(init.body), 'CbteDesde');
    estado.ultimo = Number(n);
    return new Response(`<r><Resultado>A</Resultado><CbteDesde>${n}</CbteDesde><CAE>7612345678901${n}</CAE><CAEFchVto>20261231</CAEFchVto></r>`);
  }) as unknown as Fetch;
  return { fetchArca, estado, pedidos };
}

// Mayo cerrado: AAA con honorarios de $1.000 y saldo de $10.000 a pagar; el propietario con datos fiscales.
function base() {
  const db = abrirDb(':memory:');
  db.exec(`
    INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, usd_cotizacion, costo_hora_limpieza,
      servicio_limpieza, servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base, adicional_huesped,
      cargo_tramo_1, cargo_tramo_2, cm_fee_usd, estado) VALUES
      ('2026-05', '2026-05-01', '2026-06-01', '2026-05-28', '2026-06-10', 1000, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 'cerrado');
    INSERT INTO propietario(nombre, cbu, fiscal_razon_social, fiscal_doc_tipo, fiscal_doc_nro, fiscal_condicion_iva, fiscal_domicilio)
      VALUES ('Propietario Uno', '0000000000000000000001', 'PROPIETARIO UNO', 80, '27222222228', 'consumidor_final', 'Calle Falsa 123, Rosario');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);
    INSERT INTO cuenta(nombre, moneda) VALUES ('Banco Prueba', 'ARS');
    INSERT INTO liquidacion(periodo_id, depto_id, propietario_id, cambio, comision_pct, noches_disponibles, noches_ocupadas, cant_reservas,
      ingresos_ars, ingresos_usd, costos_operativos, comisiones_ars, comisiones_usd, bruto, honorarios, saldo_anterior_ars, saldo_anterior_usd,
      movimientos_ars, movimientos_usd, conversion_ars, conversion_usd, saldo_final_ars, saldo_final_usd, calculada_en)
      VALUES (1, 1, 1, 1000, 0.2, 31, 10, 1, 0, 0, 0, 0, 0, 0, -100000, 0, 0, 0, 0, 0, 0, 1000000, 0, 'x');`);
  return db;
}

async function conApi(fn: (llamar: (metodo: string, ruta: string, cuerpo?: unknown) => Promise<{ status: number; body: any }>, db: DatabaseSync) => Promise<void>, f: Fetch, desarrollo = false) {
  const db = base();
  const guardadas = new Map<string, string>();
  const claves = { leer: (c: string) => guardadas.get(c) ?? null, guardar: (c: string, k: string) => { guardadas.set(c, k); } };
  const server = crearApp(db, '0.0.0', { claves, fetchArca: f, desarrollo }).listen(0);
  const llamar = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${ruta}`,
      { method: metodo, headers: json, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    return { status: r.status, body: await r.json() };
  };
  const error = console.error;
  console.error = () => {};  // arca.ts loguea las fallas de red
  try {
    await llamar('POST', 'emisores', { nombre: 'Emisor Uno', razon_social: 'PRUEBA UNO', cuit: '20111111112', condicion_iva: 'monotributista', punto_venta: 3, ambiente: 'homologacion' });
    await llamar('POST', 'emisores/1/certificado', CERT);
    await fn(llamar, db);
  } finally {
    console.error = error;
    server.close();
  }
  return db;
}
const pagar = async (llamar: any, importe: number, fecha = hoyLocal()) =>
  (await llamar('POST', 'liquidaciones/1/pagar', { cuenta_id: 1, fecha, importe })).body.id as number;

test('propuesta: proporcional al pago, avisa al pasar los honorarios y sin saldo no se ofrece', async () => {
  const { fetchArca } = arcaFalso();
  const db = await conApi(async (llamar) => {
    const p1 = await pagar(llamar, 500000);  // la mitad del saldo
    const a = (await llamar('GET', `pagos/${p1}/factura?emisor=1`)).body;
    assert.deepEqual([a.ofrece, a.honorarios, a.facturado, a.propuesto, a.aviso], [true, 100000, 0, 50000, null]);
    assert.equal((await llamar('POST', `pagos/${p1}/factura`, { emisor_id: 1, importe: 80000 })).status, 200);

    const p2 = await pagar(llamar, 250000);  // un cuarto: propone su cuarto, y con lo ya facturado pasa el tope
    const b = (await llamar('GET', `pagos/${p2}/factura?emisor=1`)).body;
    assert.deepEqual([b.facturado, b.propuesto], [80000, 25000]);
    assert.match(b.aviso, /pasa los honorarios/);
    assert.equal((await llamar('POST', `pagos/${p2}/factura`, { emisor_id: 1, importe: 25000 })).status, 200);
    // Lo de homologación no cuenta para producción.
    assert.equal((await llamar('GET', `pagos/${p2}/factura`)).body.facturado, 0);

    assert.match((await llamar('POST', `pagos/${p1}/factura`, { emisor_id: 1, importe: 1000 })).body.error, /ya tiene la factura 00003-00000008/);
  }, fetchArca);
  const filas = listarTransferencias(db, '2026-05')[0].pagos.map((p) => [p.factura?.estado, p.factura?.numero]);
  assert.deepEqual(filas, [['aprobado', 8], ['aprobado', 9]]);

  db.exec('UPDATE liquidacion SET saldo_final_ars = 0');
  assert.equal(propuesta(db, 1).ofrece, false);
});

test('a facturar (plan 082): pagos sin factura del mes; afuera sin datos fiscales o con facturas por fuera', async () => {
  const falso = arcaFalso();
  await conApi(async (llamar, db) => {
    // BBB sin datos fiscales, CCC con una factura por fuera en ARCA, DDD de Hornera, EEE pago anulado, FFF último intento
    // rechazado, GGG normal. AAA ya facturado en homologación.
    db.exec(`
      INSERT INTO propietario(nombre, cbu) VALUES ('Sin Fiscal', '0000000000000000000002');
      INSERT INTO propietario(nombre, cbu, fiscal_razon_social, fiscal_doc_tipo, fiscal_doc_nro, fiscal_condicion_iva, fiscal_domicilio)
        VALUES ('Con Externa', '0000000000000000000003', 'CON EXTERNA', 80, '20333333331', 'consumidor_final', 'Calle 1');
      INSERT INTO propietario(nombre, cbu, es_hornera) VALUES ('Nosotros', '0000000000000000000004', 1);
      INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('BBB', 'B', 2), ('CCC', 'C', 3), ('DDD', 'D', 4), ('EEE', 'E', 1), ('FFF', 'F', 1), ('GGG', 'G', 1);
      INSERT INTO comprobante_arca(emisor_id, fecha, cbte_tipo, punto_venta, numero, numero_hasta, doc_tipo, doc_nro, importe, importado_en)
        VALUES (1, '2026-05-20', 11, 1, 1, 1, 80, '20333333331', 50000, 'x');
      INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta, ambiente) VALUES ('Emisor Prod', 'PROD', '20999999995', 'monotributista', 4, 'produccion');`);
    const cols = (db.prepare('PRAGMA table_info(liquidacion)').all() as { name: string }[]).map((c) => c.name)
      .filter((n) => !['id', 'depto_id', 'propietario_id'].includes(n)).join(', ');
    db.exec(`INSERT INTO liquidacion(depto_id, propietario_id, ${cols}) SELECT d.id, d.propietario_id, ${cols.split(', ').map((c) => `l.${c}`).join(', ')}
      FROM liquidacion l, depto d WHERE l.id = 1 AND d.id > 1 ORDER BY d.id`);
    const pagos = [];
    for (let liq = 1; liq <= 7; liq++) pagos.push((await llamar('POST', `liquidaciones/${liq}/pagar`, { cuenta_id: 1, fecha: hoyLocal(), importe: 1000000 })).body.id as number);
    const [aaa, , , , eee, fff, ggg] = pagos;
    assert.equal((await llamar('POST', `pagos/${aaa}/factura`, { emisor_id: 1, importe: 100000 })).status, 200);
    await llamar('POST', `movimientos/${eee}/anular`, {});
    falso.estado.cae = 'rechazo';
    assert.equal((await llamar('POST', `pagos/${fff}/factura`, { emisor_id: 1, importe: 100000 })).status, 400);
    falso.estado.cae = 'ok';

    const lote = (await llamar('GET', 'facturas/a-facturar?mes=2026-05&emisor=1')).body;
    assert.deepEqual(lote.incluidos.map((x: any) => [x.codigo, x.pagoId, x.propuesto]), [['FFF', fff, 100000], ['GGG', ggg, 100000]]);
    assert.deepEqual(lote.excluidos.map((x: any) => x.codigo), ['BBB', 'CCC']);
    assert.match(lote.excluidos[0].motivo, /datos fiscales/);
    assert.match(lote.excluidos[1].motivo, /por fuera/);
    // La factura de homologación de AAA no cuenta para un emisor de producción.
    assert.deepEqual((await llamar('GET', 'facturas/a-facturar?mes=2026-05&emisor=2')).body.incluidos.map((x: any) => x.codigo), ['AAA', 'FFF', 'GGG']);

    // El lote se emite de a uno, con números consecutivos, y después no queda nada.
    const numeros = [];
    for (const x of lote.incluidos) numeros.push((await llamar('POST', `pagos/${x.pagoId}/factura`, { emisor_id: 1, importe: x.propuesto })).body.numero);
    assert.deepEqual(numeros, [9, 10]);
    assert.deepEqual((await llamar('GET', 'facturas/a-facturar?mes=2026-05&emisor=1')).body.incluidos, []);

    assert.match((await llamar('GET', 'facturas/a-facturar?mes=mayo&emisor=1')).body.error, /mes/);
    assert.match((await llamar('GET', 'facturas/a-facturar?mes=2026-05&emisor=99')).body.error, /emisor/i);
  }, falso.fetchArca);
});

test('emitir: Concepto 2 con el mes liquidado, FchVtoPago = CbteFch aunque el último autorizado sea posterior al pago', async () => {
  const falso = arcaFalso();
  falso.estado.fechaUltimo = restarDias(1);
  const db = await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000, restarDias(3));
    const r = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    assert.equal(r.status, 200, r.body.error);
    assert.equal(r.body.fecha, restarDias(1));
  }, falso.fetchArca);
  const pedido = falso.pedidos[0];
  assert.deepEqual(['Concepto', 'CbteFch', 'FchVtoPago', 'FchServDesde', 'FchServHasta', 'CbteTipo', 'ImpTotal', 'DocNro'].map((t) => entre(pedido, t)),
    ['2', arca(restarDias(1)), arca(restarDias(1)), '20260501', '20260531', '11', '1000.00', '27222222228']);
  const c = db.prepare('SELECT * FROM comprobante').get() as any;
  assert.deepEqual([c.estado, c.numero, c.cae_vencimiento, c.serv_desde, c.serv_hasta, c.importe], ['aprobado', 8, '2026-12-31', '2026-05-01', '2026-05-31', 100000]);
  assert.doesNotMatch(c.request_json, /TK|SG/);
  assert.equal(JSON.parse(c.receptor_json).razon_social, 'PROPIETARIO UNO');
});

test('rechazo de ARCA: queda el intento rechazado, el pago intacto y el ticket descartado', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'rechazo';
  const db = await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    const r = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /ARCA rechazó la factura: 600/);
  }, falso.fetchArca);
  const c = db.prepare('SELECT estado, numero, motivo FROM comprobante').get() as any;
  assert.deepEqual([c.estado, c.numero], ['rechazado', null]);
  assert.match(c.motivo, /token vencido/);
  assert.equal(db.prepare(`SELECT estado FROM movimiento WHERE tipo = 'liquidacion'`).get()!.estado, 'vigente');
  assert.equal(db.prepare(`SELECT count(*) n FROM configuracion WHERE clave LIKE 'arca.ta.%'`).get()!.n, 0);
  assert.equal(listarTransferencias(db, '2026-05')[0].pendiente, 0);
});

test('sin datos fiscales del propietario no se emite ni se guarda nada; el domicilio es opcional', async () => {
  const { fetchArca, pedidos } = arcaFalso();
  const db = await conApi(async (llamar, base) => {
    const p = await pagar(llamar, 500000);
    assert.equal((await llamar('PUT', 'propietarios/1/fiscal', { razon_social: 'PROPIETARIO UNO', doc_tipo: 80, doc_nro: '27222222228' })).status, 200);
    assert.match((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 50000 })).body.error,
      /Faltan datos fiscales de Propietario Uno \(condición frente al IVA\)/);
    assert.equal(pedidos.length, 0);
    assert.equal(base.prepare('SELECT count(*) n FROM comprobante').get()!.n, 0);

    // Sin domicilio se factura (no viaja a ARCA) y el receptor queda sin él.
    await llamar('PUT', 'propietarios/1/fiscal', { razon_social: 'PROPIETARIO UNO', doc_tipo: 80, doc_nro: '27222222228', condicion_iva: 'consumidor_final' });
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 50000 })).status, 200);
  }, fetchArca);
  assert.equal(JSON.parse((db.prepare('SELECT receptor_json FROM comprobante').get() as any).receptor_json).domicilio, null);
});

test('CAE perdido: timeout al pedir el CAE y la numeración avanzó → no se pide otro sin revisar', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'timeout';
  const db = await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 502);

    falso.estado.ultimo = 8;  // ARCA sí lo había autorizado
    falso.estado.cae = 'ok';
    const r = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /n\.º 00003-00000008: revisalo en Comprobantes en Línea/);
    assert.equal(falso.pedidos.length, 1);

    const revisado = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000, revisado: true });
    assert.equal(revisado.body.numero, 9);
  }, falso.fetchArca);
  const intentos = db.prepare('SELECT estado, response_json IS NULL AS sin_respuesta FROM comprobante ORDER BY id').all() as any[];
  assert.deepEqual(intentos.map((i) => [i.estado, i.sin_respuesta]), [['rechazado', 1], ['aprobado', 0]]);
});

test('CAE perdido: un reintento que falla antes de pedir el CAE no tapa el intento sin respuesta', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'timeout';
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 502);
    falso.estado.ultimo = 8;            // ARCA sí lo había autorizado
    falso.estado.sinRedUltimo = true;   // el reintento se corta antes de pedir el CAE
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 502);
    falso.estado.sinRedUltimo = false;
    falso.estado.cae = 'ok';
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 409);
    assert.equal(falso.pedidos.length, 1);
  }, falso.fetchArca);
});

test('CAE perdido: reintentar con otro emisor también pide revisar', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'timeout';
  await conApi(async (llamar) => {
    const otro = certificado('20222222223');
    await llamar('POST', 'emisores', { nombre: 'Emisor Dos', razon_social: 'PRUEBA DOS', cuit: '20222222223', condicion_iva: 'monotributista', punto_venta: 3, ambiente: 'homologacion' });
    assert.equal((await llamar('POST', 'emisores/2/certificado', otro)).status, 200);
    const p = await pagar(llamar, 1000000);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 502);
    falso.estado.cae = 'ok';
    const r = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 2, importe: 100000 });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /00003-00000008 de Emisor Uno/);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 2, importe: 100000, revisado: true })).status, 200);
  }, falso.fetchArca);
});

test('CAE perdido: si se corta leyendo la respuesta queda el intento sin respuesta', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'cortada';
  const db = await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 502);
  }, falso.fetchArca);
  const i = db.prepare('SELECT estado, response_json IS NULL AS sin_respuesta, json_valid(request_json) AS pedido FROM comprobante').get() as any;
  assert.deepEqual([i.estado, i.sin_respuesta, i.pedido], ['rechazado', 1, 1]);
});

test('anulación: el pago facturado queda marcado hasta la NC, que lleva Concepto 2 y el período de la factura', async () => {
  const falso = arcaFalso();
  const db = await conApi(async (llamar, db) => {
    const p = await pagar(llamar, 1000000, restarDias(2));
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    assert.match((await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {})).body.error, /este pago está vigente/);
    const { body: anulado } = await llamar('POST', `movimientos/${p}/anular`, {});
    assert.deepEqual([anulado.facturaVigente.id, anulado.facturaVigente.numero], [fac.id, 8]);

    // La marca: el pago anulado sigue en Transferencias con su factura, sin sumar a lo pagado.
    const [t] = listarTransferencias(db, '2026-05');
    assert.deepEqual([t.pagado, t.pendiente, t.pagos.length, t.pagos[0].anulado], [0, 1000000, 1, true]);

    const nc = await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    assert.equal(nc.status, 200, nc.body.error);
    assert.equal(nc.body.cbteTipo, 13);
    assert.equal(listarTransferencias(db, '2026-05')[0].pagos.length, 0);
    assert.match((await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {})).body.error, /ya tiene su nota de crédito/);
  }, falso.fetchArca);
  const pedido = falso.pedidos[1];
  assert.deepEqual(['Concepto', 'CbteTipo', 'CbteFch', 'FchVtoPago', 'FchServDesde', 'FchServHasta', 'Nro', 'ImpTotal'].map((t) => entre(pedido, t)),
    ['2', '13', arca(hoyLocal()), arca(hoyLocal()), '20260501', '20260531', '8', '1000.00']);
  const c = db.prepare(`SELECT asociado_id, serv_desde, serv_hasta FROM comprobante WHERE cbte_tipo = 13`).get() as any;
  assert.deepEqual([c.asociado_id, c.serv_desde, c.serv_hasta], [1, '2026-05-01', '2026-05-31']);
  assert.equal(db.prepare(`SELECT estado FROM movimiento WHERE tipo = 'liquidacion'`).get()!.estado, 'anulado');
});

test('PDF: datos del comprobante con QR, y la hoja del depto suma sus facturas vigentes', async () => {
  const falso = arcaFalso();
  await conApi(async (llamar, db) => {
    const p = await pagar(llamar, 1000000);
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    const { body: c } = await llamar('GET', `comprobantes/${fac.id}`);
    assert.deepEqual([c.tipo, c.letra, c.codigo, c.numero, c.servDesde, c.servHasta, c.asociado], ['FACTURA C', 'C', '11', '00003-00000008', '2026-05-01', '2026-05-31', null]);
    assert.match(c.detalle, /Honorarios de administración — AAA Depto A — 2026-05/);
    assert.match(c.qr, /^<svg[^>]+viewBox="0 0 \d+ \d+"/);
    // Sin generador de PDF (tests) la ruta lo dice en vez de romperse.
    assert.match((await llamar('GET', `comprobantes/${fac.id}/pdf`)).body.error, /no genera PDF/);

    assert.deepEqual(hojaDepto(db, '2026-05', 'AAA').facturas.map((x) => x.numero), ['00003-00000008']);
    // Con un emisor activo en producción, las de prueba ya no van al papel del propietario.
    db.exec(`INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta, ambiente) VALUES ('Dos', 'PRUEBA DOS', '27222222228', 'monotributista', 1, 'produccion')`);
    assert.equal(hojaDepto(db, '2026-05', 'AAA').facturas.length, 0);
    db.exec(`UPDATE emisor SET activo = 0 WHERE id = 2`);

    await llamar('POST', `movimientos/${p}/anular`, {});
    const { body: nc } = await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    const { body: dn } = await llamar('GET', `comprobantes/${nc.id}`);
    assert.deepEqual([dn.tipo, dn.asociado.numero, dn.asociado.tipo], ['NOTA DE CRÉDITO C', '00003-00000008', 'FACTURA C']);
    assert.equal(hojaDepto(db, '2026-05', 'AAA').facturas.length, 0);  // con NC la factura ya no va
  }, falso.fetchArca);
});

// Pantalla Comprobantes (plan 035). El emisor de los tests está en homologación: la lista se pide en desarrollo.
const mesDe = (fecha: string) => fecha.slice(0, 7);
const mesAnterior = (mes: string) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);

test('comprobantes: la factura aparece en el mes de su emisión, con el neto del emisor', async () => {
  const { fetchArca } = arcaFalso();
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    const { body } = await llamar('GET', `comprobantes?mes=${mesDe(fac.fecha)}`);
    assert.deepEqual(body.filas.map((f: any) => [f.tipo, f.numero, f.codigo, f.propietario, f.estado]), [['FACTURA C', '00003-00000008', 'AAA', 'PROPIETARIO UNO', 'aprobado']]);
    assert.deepEqual(body.totales, [{ emisor_id: 1, emisor: 'Emisor Uno', neto: 100000, cantidad: 1 }]);
    assert.deepEqual((await llamar('GET', `comprobantes?mes=${mesAnterior(mesDe(fac.fecha))}`)).body.filas, []);
  }, fetchArca, true);
});

test('comprobantes: un rechazo queda pendiente hasta que un reintento sale aprobado', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'rechazo';
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    const mes = mesDe(hoyLocal());
    const { body } = await llamar('GET', `comprobantes?mes=${mes}`);
    assert.deepEqual(body.filas.map((f: any) => [f.id, f.estado, f.numero]), [[2, 'rechazado', null]]);  // solo el último intento
    assert.match(body.filas[0].motivo, /token vencido/);
    assert.deepEqual(body.totales, []);

    falso.estado.cae = 'ok';
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).status, 200);
    assert.deepEqual((await llamar('GET', `comprobantes?mes=${mes}`)).body.filas.map((f: any) => f.estado), ['aprobado']);
  }, falso.fetchArca, true);
});

test('comprobantes: factura de un pago anulado ofrece la NC; con la NC las dos filas se cruzan y el neto da 0', async () => {
  const { fetchArca } = arcaFalso();
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    await llamar('POST', `movimientos/${p}/anular`, {});
    const mes = mesDe(hoyLocal());
    let { body } = await llamar('GET', `comprobantes?mes=${mes}`);
    assert.deepEqual(body.filas.map((f: any) => [f.nc_pendiente, f.pago_anulado]), [[true, true]]);

    await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    ({ body } = await llamar('GET', `comprobantes?mes=${mes}`));
    assert.deepEqual(body.filas.map((f: any) => [f.tipo, f.anulada_por, f.anula, f.nc_pendiente]), [
      ['FACTURA C', '00003-00000009', null, false],
      ['NOTA DE CRÉDITO C', null, '00003-00000008', false],
    ]);
    assert.deepEqual(body.totales.map((t: any) => [t.neto, t.cantidad]), [[0, 2]]);
  }, fetchArca, true);
});

test('comprobantes: una NC rechazada queda pendiente hasta que sale la NC', async () => {
  const falso = arcaFalso();
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    await llamar('POST', `movimientos/${p}/anular`, {});
    falso.estado.cae = 'rechazo';
    await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    const mes = mesDe(hoyLocal());
    const filas = async () => (await llamar('GET', `comprobantes?mes=${mes}`)).body.filas.map((f: any) => [f.tipo, f.estado, f.nc_pendiente]);
    assert.deepEqual(await filas(), [['FACTURA C', 'aprobado', true], ['NOTA DE CRÉDITO C', 'rechazado', false]]);
    falso.estado.cae = 'ok';
    await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    assert.deepEqual(await filas(), [['FACTURA C', 'aprobado', false], ['NOTA DE CRÉDITO C', 'aprobado', false]]);
  }, falso.fetchArca, true);
});

test('comprobantes: sin desarrollo no se ven los de homologación; mes inválido y detalle sin el ticket', async () => {
  const { fetchArca } = arcaFalso();
  await conApi(async (llamar) => {
    const p = await pagar(llamar, 1000000);
    const { body: fac } = await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 });
    assert.deepEqual((await llamar('GET', `comprobantes?mes=${mesDe(fac.fecha)}`)).body, { filas: [], totales: [] });

    const mal = await llamar('GET', 'comprobantes?mes=mal');
    assert.equal(mal.status, 400);
    assert.match(mal.body.error, /Mes inválido/);

    const { body: d } = await llamar('GET', `comprobantes/${fac.id}/detalle`);
    assert.deepEqual([d.numero, d.emisor, d.receptor.razon_social], ['00003-00000008', 'Emisor Uno', 'PROPIETARIO UNO']);
    assert.ok(d.request_json && d.response_json);
    assert.doesNotMatch(JSON.stringify(d), /TK|SG/);
    assert.equal((await llamar('GET', 'comprobantes/99/detalle')).status, 400);
  }, fetchArca);
});

// ---- Factura libre (plan 095): a un tercero o a un propietario, sin pago.

const TERCERO = { razon_social: 'Empresa Ficticia SA', doc_tipo: 80, doc_nro: '30712345671', condicion_iva: 'consumidor_final' };
const libre = (cambio: object = {}) => ({ emisor_id: 1, receptor: { tercero_id: 1 }, descripcion: 'Limpieza extra', importe: 50000,
  concepto: 2, fecha: hoyLocal(), serv_desde: restarDias(5), serv_hasta: hoyLocal(), ...cambio });
const cuantos = (db: DatabaseSync) => (db.prepare('SELECT count(*) n FROM comprobante').get() as { n: number }).n;

test('factura libre: a un tercero (servicios) y a un propietario (productos), en Comprobantes, el PDF y lo facturado', async () => {
  const falso = arcaFalso();
  const db = await conApi(async (llamar, db) => {
    assert.equal((await llamar('POST', 'terceros', TERCERO)).status, 200);
    db.exec(`INSERT INTO propietario(nombre) VALUES ('Sin Fiscal')`);
    const rec = (await llamar('GET', 'facturas/receptores')).body;
    assert.deepEqual([rec.terceros.map((t: any) => t.razon_social), rec.propietarios.map((p: any) => [p.nombre, p.completo])],
      [['Empresa Ficticia SA'], [['Propietario Uno', true], ['Sin Fiscal', false]]]);
    const a = await llamar('POST', 'facturas/libre', libre({ descripcion: '  Limpieza extra  ' }));
    assert.equal(a.status, 200, a.body.error);
    assert.deepEqual([a.body.numero, a.body.fecha], [8, hoyLocal()]);
    const b = await llamar('POST', 'facturas/libre', libre({ receptor: { propietario_id: 1 }, descripcion: 'Venta de blanquería', concepto: 1,
      fecha: restarDias(4), serv_desde: undefined, serv_hasta: undefined }));
    assert.equal(b.status, 200, b.body.error);
    assert.deepEqual([b.body.numero, b.body.fecha], [9, restarDias(4)]);

    const filas = db.prepare(`SELECT movimiento_id, periodo_id, tercero_id, propietario_id, concepto, serv_desde, descripcion, json_extract(receptor_json, '$.razon_social') AS r
        FROM comprobante ORDER BY id`).all().map((x) => ({ ...x }));
    assert.deepEqual(filas, [
      { movimiento_id: null, periodo_id: null, tercero_id: 1, propietario_id: null, concepto: 2, serv_desde: restarDias(5), descripcion: 'Limpieza extra', r: 'Empresa Ficticia SA' },
      { movimiento_id: null, periodo_id: null, tercero_id: null, propietario_id: 1, concepto: 1, serv_desde: null, descripcion: 'Venta de blanquería', r: 'PROPIETARIO UNO' },
    ]);

    // Comprobantes: libres, sin depto, con la NC a mano; el PDF dice lo facturado.
    const { filas: lista } = (await llamar('GET', `comprobantes?mes=${hoyLocal().slice(0, 7)}`)).body;
    const de = (n: number) => lista.find((f: any) => f.numero_n === n);
    assert.deepEqual([de(8).libre, de(8).codigo, de(8).propietario, de(8).descripcion, de(8).nc_disponible, de(8).nc_pendiente, de(8).moneda],
      [true, null, 'Empresa Ficticia SA', 'Limpieza extra', true, false, 'ARS']);
    const pdf = (await llamar('GET', `comprobantes/${b.body.id}`)).body;
    assert.deepEqual([pdf.detalle, pdf.servDesde, pdf.receptor.doc_nro], ['Venta de blanquería', null, '27222222228']);
    assert.equal((await llamar('GET', `comprobantes/${a.body.id}/detalle`)).body.codigo, null);
    // En producción suma a lo facturado del emisor (el tope del monotributo).
    db.exec(`UPDATE comprobante SET ambiente = 'produccion'`);
    assert.equal((await llamar('GET', 'emisores')).body[0].facturado_anio, 100000);
  }, falso.fetchArca, true);
  const [servicio, producto] = falso.pedidos;
  assert.deepEqual(['Concepto', 'DocNro', 'CbteFch', 'FchServDesde', 'FchServHasta', 'FchVtoPago', 'ImpTotal'].map((t) => entre(servicio, t)),
    ['2', '30712345671', arca(hoyLocal()), arca(restarDias(5)), arca(hoyLocal()), arca(hoyLocal()), '500.00']);
  assert.deepEqual(['Concepto', 'DocNro', 'CbteFch'].map((t) => entre(producto, t)), ['1', '27222222228', arca(restarDias(4))]);
  assert.doesNotMatch(producto, /FchServDesde|FchVtoPago/);
  // La auditoría nombra la factura libre por su receptor.
  const facturas = listarAuditoria(db, hoyLocal().slice(0, 7)).filter((f) => f.tipo === 'Factura');
  assert.deepEqual(facturas.map((f) => f.referencia).sort(), ['Empresa Ficticia SA', 'PROPIETARIO UNO']);
});

test('factura libre: un dato mal no llega a ARCA ni deja rastro', async () => {
  const falso = arcaFalso();
  await conApi(async (llamar, db) => {
    assert.equal((await llamar('POST', 'terceros', TERCERO)).status, 200);
    db.exec(`INSERT INTO propietario(nombre) VALUES ('Sin Fiscal')`);
    const mal = async (cambio: object, mensaje: RegExp) => {
      const r = await llamar('POST', 'facturas/libre', libre(cambio));
      assert.equal(r.status, 400, JSON.stringify(cambio));
      assert.match(r.body.error, mensaje, JSON.stringify(cambio));
    };
    await mal({ importe: 0 }, /centavos enteros y positivos/);
    await mal({ importe: 'x' }, /centavos enteros y positivos/);
    await mal({ importe: 10.5 }, /centavos enteros y positivos/);
    await mal({ descripcion: '   ' }, /Falta la descripción/);
    await mal({ descripcion: 'x'.repeat(201) }, /hasta 200 caracteres/);
    await mal({ concepto: 3 }, /Productos o Servicios/);
    await mal({ fecha: '19/12/2026' }, /Fecha inválida/);
    await mal({ fecha: '2026-02-30' }, /Fecha inválida/);
    await mal({ fecha: restarDias(-1) }, /no fechas futuras/);
    await mal({ fecha: restarDias(11) }, /hasta 10 días antes/);
    await mal({ concepto: 1, fecha: restarDias(6) }, /productos con fecha de hasta 5 días/);
    await mal({ serv_desde: undefined }, /va el período/);
    await mal({ serv_desde: hoyLocal(), serv_hasta: restarDias(1) }, /termina antes de empezar/);
    await mal({ receptor: null }, /Elegí a quién/);
    await mal({ receptor: { tercero_id: 99 } }, /No existe ese tercero/);
    await mal({ receptor: { propietario_id: 99 } }, /No existe el propietario/);
    await mal({ receptor: { propietario_id: 2 } }, /Faltan datos fiscales de Sin Fiscal/);
    db.exec('UPDATE emisor SET activo = 0');
    await mal({}, /no está activo/);
    assert.equal(cuantos(db), 0);
  }, falso.fetchArca);
  assert.equal(falso.pedidos.length, 0);
});

test('factura libre: una fecha anterior al último autorizado se avisa antes de pedir el CAE', async () => {
  const falso = arcaFalso();
  falso.estado.fechaUltimo = restarDias(1);
  await conApi(async (llamar, db) => {
    await llamar('POST', 'terceros', TERCERO);
    const r = await llamar('POST', 'facturas/libre', libre({ fecha: restarDias(3) }));
    assert.equal(r.status, 400);
    assert.match(r.body.error, new RegExp(`ARCA ya tiene un comprobante del ${restarDias(1).split('-').reverse().join('/')}`));
    assert.equal(cuantos(db), 0);
    // El mismo día del último sí sale, con esa fecha.
    assert.equal((await llamar('POST', 'facturas/libre', libre({ fecha: restarDias(1) }))).body.fecha, restarDias(1));
  }, falso.fetchArca);
  assert.equal(falso.pedidos.length, 1);
});

test('factura libre: el rechazo de ARCA queda guardado pero no pendiente en Comprobantes ni en los avisos', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'rechazo';
  const db = await conApi(async (llamar) => {
    await llamar('POST', 'terceros', TERCERO);
    const r = await llamar('POST', 'facturas/libre', libre());
    assert.equal(r.status, 400);
    assert.match(r.body.error, /ARCA rechazó la factura/);
    assert.deepEqual((await llamar('GET', `comprobantes?mes=${hoyLocal().slice(0, 7)}`)).body.filas, []);
  }, falso.fetchArca, true);
  assert.equal((db.prepare(`SELECT estado FROM comprobante`).get() as { estado: string }).estado, 'rechazado');
  assert.doesNotMatch(JSON.stringify(calcularAvisos(db, { pc: 'PC-1', local: false, desarrollo: true }).problemas), /factura/i);
});

test('factura libre: un timeout pide revisar la próxima libre del emisor, no la factura de un pago', async () => {
  const falso = arcaFalso();
  falso.estado.cae = 'timeout';
  await conApi(async (llamar) => {
    await llamar('POST', 'terceros', TERCERO);
    falso.estado.sinRedUltimo = true;  // se corta antes de pedir el CAE: no se emitió
    assert.match((await llamar('POST', 'facturas/libre', libre())).body.error, /^Sin conexión con ARCA: la factura no se emitió\. Probá de nuevo en un rato desde Nueva factura\.$/);
    falso.estado.sinRedUltimo = false;
    const r0 = await llamar('POST', 'facturas/libre', libre());
    assert.equal(r0.status, 502);
    // Una libre no tiene pago ni queda pendiente en Transferencias (plan 096).
    assert.doesNotMatch(r0.body.error, /pago|Transferencias/);
    assert.match(r0.body.error, /puede haber autorizado la factura.*Nueva factura/);
    falso.estado.cae = 'ok';
    falso.estado.ultimo = 8;  // ARCA sí la había autorizado
    const p = await pagar(llamar, 1000000);
    assert.equal((await llamar('POST', `pagos/${p}/factura`, { emisor_id: 1, importe: 100000 })).body.numero, 9);
    const r = await llamar('POST', 'facturas/libre', libre());
    assert.equal(r.status, 409);
    assert.match(r.body.error, /n\.º 00003-00000008: revisalo/);
    assert.equal((await llamar('POST', 'facturas/libre', libre({ revisado: true }))).body.numero, 10);
  }, falso.fetchArca);
});

test('factura libre: la NC la anula entera cuando se quiera, con su concepto y receptor', async () => {
  const falso = arcaFalso();
  const db = await conApi(async (llamar) => {
    await llamar('POST', 'terceros', TERCERO);
    const { body: fac } = await llamar('POST', 'facturas/libre', libre({ concepto: 1, serv_desde: undefined, serv_hasta: undefined }));
    // Editar el tercero después no cambia lo emitido.
    assert.equal((await llamar('PUT', 'terceros/1', { ...TERCERO, razon_social: 'Empresa Renombrada SA' })).status, 200);
    const nc = await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {});
    assert.equal(nc.status, 200, nc.body.error);
    assert.equal(nc.body.cbteTipo, 13);
    const { filas } = (await llamar('GET', `comprobantes?mes=${hoyLocal().slice(0, 7)}`)).body;
    assert.deepEqual(filas.map((f: any) => [f.tipo, f.nc_disponible, f.anulada_por !== null]), [['FACTURA C', false, true], ['NOTA DE CRÉDITO C', false, false]]);
    assert.match((await llamar('POST', `comprobantes/${fac.id}/nota-credito`, {})).body.error, /ya tiene su nota de crédito/);
  }, falso.fetchArca, true);
  const nc = db.prepare(`SELECT tercero_id, concepto, serv_desde, descripcion, importe, json_extract(receptor_json, '$.razon_social') AS r FROM comprobante WHERE cbte_tipo = 13`).get();
  assert.deepEqual({ ...nc }, { tercero_id: 1, concepto: 1, serv_desde: null, descripcion: 'Limpieza extra', importe: 50000, r: 'Empresa Ficticia SA' });
  assert.equal(entre(falso.pedidos[1], 'Concepto'), '1');
  assert.doesNotMatch(falso.pedidos[1], /FchServDesde/);
});
