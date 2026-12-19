// Correr: npm test
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { abrirDb, VERSION_ESQUEMA } from './db.ts';
import { crearApp } from './app.ts';
import { sello } from './sello.ts';
import { aplicarRestauracion, carpetaBackups, elegirCarpeta, hacerBackup, prepararBaseVacia, prepararRestauracion, respaldar, ultimasCopias, MAX_BACKUPS } from './backup.ts';

// Carpeta temporal que se borra al terminar el test.
function temporal(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hornera-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Levanta la API en un puerto libre, corre `fn` con la URL base y la cierra.
async function conApi(db: DatabaseSync, fn: (base: string, port: number) => Promise<void>, opciones?: Parameters<typeof crearApp>[2]) {
  const server = crearApp(db, '0.0.0', opciones).listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    server.close();
  }
}

// Pedido con headers que fetch no deja poner (Host, Sec-Fetch-Site).
const pedido = (port: number, metodo: string, ruta: string, headers: Record<string, string>) => new Promise<number>((ok, error) => {
  request({ port, host: '127.0.0.1', method: metodo, path: ruta, headers }, (res) => {
    res.resume();
    ok(res.statusCode!);
  }).on('error', error).end();
});

const periodo = (db: DatabaseSync, mes: string, inicio: string, cierre: string) => db.prepare(`
  INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, costo_hora_limpieza,
    servicio_limpieza, servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base,
    adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd)
  VALUES (?, ?, ?, ?, ?, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1)`).run(mes, inicio, cierre, cierre, cierre);

test('la API lista deptos con su propietario', () => {
  const db = abrirDb(':memory:');
  db.exec(`INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
           INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1)`);
  return conApi(db, async (base) => {
    const deptos = await (await fetch(`${base}/api/deptos`)).json();
    assert.deepEqual(deptos.map((d: any) => [d.codigo, d.propietario, d.fotos]), [['AAA', 'Propietario Uno', []]]);
  });
});

test('la API rechaza pedidos con un Host ajeno (DNS rebinding)', () => conApi(abrirDb(':memory:'), async (_base, port) => {
  assert.equal(await pedido(port, 'GET', '/api/estado', { host: 'atacante.com' }), 403);
  assert.equal(await pedido(port, 'GET', '/api/estado', { host: `atacante.com:${port}` }), 403);
  assert.equal(await pedido(port, 'GET', '/api/estado', { host: `127.0.0.1:${port}` }), 200);
  assert.equal(await pedido(port, 'GET', '/api/estado', { host: `localhost:${port}` }), 200);
}));

test('la API rechaza escrituras que el navegador marca como de otro sitio', () => conApi(abrirDb(':memory:'), async (_base, port) => {
  const host = `127.0.0.1:${port}`;
  assert.equal(await pedido(port, 'POST', '/api/stays/sincronizar', { host, 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await pedido(port, 'PUT', '/api/stays/credenciales', { host, 'sec-fetch-site': 'same-site' }), 403);
  // Desde la propia app (o sin el header, fuera de un navegador) pasa y responde según la ruta.
  assert.equal(await pedido(port, 'POST', '/api/stays/sincronizar', { host, 'sec-fetch-site': 'same-origin' }), 400);
  assert.equal(await pedido(port, 'GET', '/api/estado', { host, 'sec-fetch-site': 'cross-site' }), 200);
}));

test('los errores de la API vuelven como JSON', () => {
  const db = abrirDb(':memory:');
  return conApi(db, async (base) => {
    const noExiste = await fetch(`${base}/api/nada`);
    assert.equal(noExiste.status, 404);
    assert.match((await noExiste.json()).error, /No existe GET \/api\/nada/);

    const sinArchivo = await fetch(`${base}/api/importar/excel`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(sinArchivo.status, 400);
    assert.match((await sinArchivo.json()).error, /Falta el archivo/);

    db.close(); // cualquier consulta falla
    const falla = await fetch(`${base}/api/deptos`);
    assert.equal(falla.status, 500);
    assert.equal(typeof (await falla.json()).error, 'string');
  });
});

test('reservas del período: las que tienen noches en él o llegan en él, con lo cobrado neto', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);
    INSERT INTO medio_pago(stays_id, nombre, tipo_stays, moneda, descuenta_comision) VALUES ('mp', 'MP', 'mercadopago', 'ARS', 1);
    INSERT INTO reserva(codigo, depto_id, llegada, salida, moneda, raw_json, sincronizada_en) VALUES
      ('CRUZA', 1, '2026-04-28', '2026-05-03', 'ARS', '{}', 'x'),
      ('ABRIL', 1, '2026-04-20', '2026-05-01', 'ARS', '{}', 'x'),
      ('CANCELADA', 1, '2026-05-31', '2026-05-31', 'ARS', '{}', 'x'),
      ('JUNIO', 1, '2026-06-01', '2026-06-04', 'ARS', '{}', 'x');
    INSERT INTO pago(stays_id, reserva_id, medio_pago_id, tipo, estado, importe, comision, raw_json) VALUES
      ('p1', 1, 1, 'credit', 'completed', 100000, 5000, '{}'),
      ('p2', 1, 1, 'credit', 'pending', 70000, NULL, '{}');`);
  return conApi(db, async (base) => {
    const filas = await (await fetch(`${base}/api/reservas?mes=2026-05`)).json();
    assert.deepEqual(filas.map((r: any) => [r.codigo, r.cobrado_ars]), [['CRUZA', 95000], ['CANCELADA', 0]]);
    assert.deepEqual(await (await fetch(`${base}/api/reservas?mes=2030-01`)).json(), []);
  });
});

test('credenciales de Stays: se guardan, la clave no vuelve y sin ellas no se sincroniza', () => {
  let guardadas: { usuario: string; clave: string } | null = null;
  const credenciales = { leer: () => guardadas, guardar: (c: { usuario: string; clave: string }) => { guardadas = c; } };
  return conApi(abrirDb(':memory:'), async (base) => {
    const json = { 'Content-Type': 'application/json' };
    const sincronizar = () => fetch(`${base}/api/stays/sincronizar`, { method: 'POST', headers: json, body: '{"mes":"2026-05"}' });

    assert.equal((await sincronizar()).status, 400);
    assert.equal((await fetch(`${base}/api/stays/credenciales`, { method: 'PUT', headers: json, body: '{"usuario":"u"}' })).status, 400);
    const put = await fetch(`${base}/api/stays/credenciales`, { method: 'PUT', headers: json, body: '{"usuario":" u ","clave":"secreta"}' });
    assert.deepEqual(await put.json(), { usuario: 'u' });
    assert.deepEqual(guardadas, { usuario: 'u', clave: 'secreta' });
    assert.equal(await (await fetch(`${base}/api/stays`)).text(), '{"usuario":"u"}');
    // Con credenciales pero sin períodos: el error es del negocio, no de credenciales.
    assert.match((await (await sincronizar()).json()).error, /importá primero el Excel/);
  }, { credenciales });
});

test('asistente: la key se guarda y solo vuelven sus últimos 4; el modelo y el esfuerzo, de una lista cerrada', () => {
  let guardada: string | null = null;
  const claveIa = { leer: () => guardada, guardar: (c: string) => { guardada = c; } };
  return conApi(abrirDb(':memory:'), async (base) => {
    const json = { 'Content-Type': 'application/json' };
    const put = (ruta: string, cuerpo: unknown) => fetch(`${base}/api/ia/${ruta}`, { method: 'PUT', headers: json, body: JSON.stringify(cuerpo) });
    assert.deepEqual(await (await fetch(`${base}/api/ia/clave`)).json(), { final: null });
    assert.equal((await put('clave', { clave: 'otra-cosa' })).status, 400);
    assert.deepEqual(await (await put('clave', { clave: ' sk-ant-api03-ficticia-WXYZ ' })).json(), { final: 'WXYZ' });
    assert.equal(guardada, 'sk-ant-api03-ficticia-WXYZ');
    assert.deepEqual(await (await fetch(`${base}/api/ia/clave`)).json(), { final: 'WXYZ' });

    assert.deepEqual(await (await fetch(`${base}/api/ia/configuracion`)).json(), { modelo: 'claude-sonnet-5-5', esfuerzo: 'low' });
    assert.equal((await put('configuracion', { modelo: 'gpt-5' })).status, 400);
    assert.equal((await put('configuracion', { esfuerzo: 'max' })).status, 400);
    assert.deepEqual(await (await put('configuracion', { modelo: 'claude-opus-5-5' })).json(), { modelo: 'claude-opus-5-5', esfuerzo: 'low' });
    assert.deepEqual(await (await put('configuracion', { esfuerzo: 'high' })).json(), { modelo: 'claude-opus-5-5', esfuerzo: 'high' });
  }, { claveIa });
});

test('asistente: preguntar, una a la vez por conversación, y el historial de esta PC', async () => {
  let soltar = () => {};
  let pedidos = 0;
  // Cliente falso: contesta "Respuesta N"; la segunda pregunta espera hasta soltar().
  const clienteIa = {
    create: async () => {
      const n = ++pedidos;
      if (n === 2) await new Promise<void>((ok) => { soltar = ok; });
      return { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: `Respuesta ${n}` }], stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never;
    },
  };
  await conApi(abrirDb(':memory:'), async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/ia/estado`)).json(), { disponible: true });
    const preguntar = (cuerpo: object) => fetch(`${base}/api/ia/preguntar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    const r1 = await (await preguntar({ pregunta: '¿Cuántos deptos hay?', pantalla: 'Deptos', mes: '2026-09' })).json();
    assert.equal(r1.texto, 'Respuesta 1');

    const lenta = preguntar({ conversacion_id: r1.conversacion_id, pregunta: 'Otra' });
    while (pedidos < 2) await new Promise((ok) => setTimeout(ok, 5));
    assert.equal((await preguntar({ conversacion_id: r1.conversacion_id, pregunta: 'Y otra' })).status, 409);
    soltar();
    assert.equal((await (await lenta).json()).texto, 'Respuesta 2');

    const lista = await (await fetch(`${base}/api/ia/conversaciones`)).json();
    assert.deepEqual(lista.map((c: { titulo: string }) => c.titulo), ['¿Cuántos deptos hay?']);
    const conv = await (await fetch(`${base}/api/ia/conversaciones/${r1.conversacion_id}`)).json();
    assert.deepEqual(conv.turnos.map((t: { pregunta: string; texto: string; modelo: string }) => [t.pregunta, t.texto, t.modelo]),
      [['¿Cuántos deptos hay?', 'Respuesta 1', 'claude-sonnet-5-5'], ['Otra', 'Respuesta 2', 'claude-sonnet-5-5']]);
    assert.equal((await fetch(`${base}/api/ia/conversaciones/${r1.conversacion_id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/api/ia/conversaciones`)).json(), []);
  }, { clienteIa });
  // Sin key ni cliente: no disponible, y preguntar lo dice.
  await conApi(abrirDb(':memory:'), async (base) => {
    assert.equal((await (await fetch(`${base}/api/ia/estado`)).json()).disponible, false);
    const r = await fetch(`${base}/api/ia/preguntar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"pregunta":"Hola"}' });
    assert.match((await r.json()).error, /Falta cargar la API key/);
  });
});

test('"traer mes": uno por vez, y la clave solo viaja a una URL de Stays permitida', async (t) => {
  let pedidosAStays = 0;
  const staysLento = createServer((_req, res) => { pedidosAStays++; setTimeout(() => res.writeHead(401).end(), 300); }).listen(0);
  t.after(() => staysLento.close());
  const db = abrirDb(':memory:');
  periodo(db, '2026-04', '2026-04-01', '2026-05-01');
  const credenciales = { leer: () => ({ usuario: 'u', clave: 'c' }), guardar: () => {} };
  await conApi(db, async (base) => {
    const sincronizar = () => fetch(`${base}/api/stays/sincronizar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"mes":"2026-05"}' });
    const estados = (await Promise.all([sincronizar(), sincronizar()])).map((r) => r.status).sort();
    assert.deepEqual(estados, [400, 409]); // el primero termina con "Stays rechazó…", el segundo ni arranca

    const antes = pedidosAStays;
    db.prepare(`INSERT INTO configuracion(clave, valor) VALUES ('stays.url', 'http://otro-sitio.com')`).run();
    const r = await sincronizar();
    assert.match((await r.json()).error, /URL de Stays no permitida/);
    assert.equal(pedidosAStays, antes);
  }, { credenciales, urlStays: `http://127.0.0.1:${(staysLento.address() as AddressInfo).port}` });
});

test('abrir una base existente no vuelve a crear el esquema', (t) => {
  const ruta = join(temporal(t), 'h.db');
  const a = abrirDb(ruta);
  a.exec(`INSERT INTO propietario(nombre) VALUES ('Propietario Uno')`);
  a.close();
  const b = abrirDb(ruta);
  assert.equal((b.prepare('SELECT count(*) n FROM propietario').get() as any).n, 1);
  b.close();
});

test('una base del esquema 1 migrada queda igual que una base nueva', (t) => {
  // El esquema 1 es el actual con la tabla liquidacion como era antes de la migración 1 → 2
  // y sin la tabla terminal (3 → 4) ni las fotos del depto (4 → 5) ni el vínculo del propietario con Stays (5 → 6)
  // ni los datos nuevos de la reserva (6 → 7) ni el dueño de la liquidación (7 → 8)
  // ni la fecha de la cotización del período (8 → 9) ni la facturación ARCA (9 → 10)
  // ni lo importado de Mis Comprobantes (10 → 11) ni el origen de los gastos importados (11 → 12) ni la moneda de la liquidación (12 → 13)
  // ni la marca de saldado por fuera (16 → 17) ni los gastos ajenos (17 → 18) ni la ficha del depto (18 → 19) ni la limpieza (19 → 20)
  // ni las conversaciones del asistente (20 → 21) ni sus propuestas, los adjuntos y la marca "con IA" (22 → 23)
  // ni el % de comisión estimada del medio de pago (23 → 24) ni los resúmenes de tarjeta (25 → 26) ni los mails (26 → 27)
  // ni el estado manual del depto (27 → 28) ni el bot de WhatsApp (29 → 30) ni los conceptos que van a Costos (30 → 31).
  const actual = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const v1 = actual
    .replace(/^\s*(-- Datos para facturarle|-- que vienen del Excel en texto libre|fiscal_).*\r?\n/gm, '')
    .replace(/CREATE TABLE (emisor|comprobante|comprobante_arca|tercero) \([^;]*;/g, '') // y la 34 → 35 (tercero)
    .replace(/CREATE (UNIQUE )?INDEX (ix|uq)_cbte_[^;]*;/g, '')
    .replace(/CREATE TABLE terminal \([^;]*;/, '')
    .replace(/^\s*conversion_usd .*\r?\n/m, '')
    .replace(/^\s*fotos .*\r?\n/m, '')
    .replace(/^\s*notas .*-- ficha:.*\r?\n/m, '')
    .replace(/^\s*estado_manual .*\r?\n/m, '') // 27 → 28
    .replace(/^\s*(-- 1 = sus gastos de depto van a Costos|es_costo |-- Gasto que va a Costos|-- Marcar un concepto después).*\r?\n/gm, '') // 30 → 31
    .replace(/CREATE TRIGGER tr_mov_es_costo_[\s\S]*?END;/g, '')
    .replace(/CREATE TABLE depto_(servicio|clave|contacto) \([^;]*;|CREATE INDEX ix_(servicio|clave|contacto)_[^;]*;/g, '')
    .replace(/,\s*\r?\n\s*stays_owner_id .*\r?\n/, '\n')
    .replace(/CREATE UNIQUE INDEX uq_propietario_stays[^;]*;/, '')
    .replace(/^\s*propietario_id\s+INTEGER REFERENCES.*\r?\n/m, '')
    .replace(/CREATE INDEX ix_liq_propietario[^;]*;/, '')
    .replace(/^\s*(-- Cancelada en Stays|cancelada |-- Del detalle de la reserva|hora_llegada |hora_salida |desglose_json ).*\r?\n/gm, '')
    .replace(/^\s*(-- Día del valor de la API|usd_cotizacion_fecha |usd_cotizacion_provisoria ).*\r?\n/gm, '')
    .replace(/^\s*origen\s+TEXT,.*\r?\n/m, '')
    .replace(/CREATE UNIQUE INDEX uq_mov_origen[^;]*;/, '')
    .replace(/^\s*moneda .*-- en la que liquidaba el dueño al cerrar\r?\n/m, '')
    .replace(/^\s*(-- Saldado por fuera|saldado_fuera(_nota)? ).*\r?\n/gm, '')
    .replace(/CREATE TABLE gasto_ajeno \([^;]*;|CREATE INDEX ix_ajeno_periodo[^;]*;|CREATE TRIGGER tr_ajeno_[\s\S]*?END;/g, '')
    .replace(/CREATE TABLE (tarjeta_resumen|consumo_tarjeta|envio_mail|contacto_whatsapp|mensaje_whatsapp) \([^;]*;|CREATE INDEX ix_(consumo|envio_mail|mensaje_whatsapp)_[^;]*;/g, '') // 25 → 26, 26 → 27 y 29 → 30
    .replace(/CREATE TABLE (tarea_limpieza|liquidacion_limpieza|liquidacion_limpieza_operaria) \([^;]*;|CREATE INDEX ix_(tarea_limpieza|liq_limpieza)_[^;]*;|CREATE TRIGGER tr_(liq_limpieza_pisa|mov_anulado_libera_liq_limpieza)[\s\S]*?END;/g, '')
    .replace(/CREATE TABLE (conversacion_ia|respuesta_ia|propuesta_ia|adjunto|adjunto_movimiento) \([^;]*;|CREATE INDEX ix_(conversacion|respuesta|propuesta)_ia[^;]*;|CREATE INDEX ix_adjunto_[^;]*;/g, '')
    .replace(/despues_json TEXT,\s*\r?\n\s*con_ia .*\r?\n/, 'despues_json TEXT\n')
    .replace(/^\s*comision_pct\s+REAL .*-- estimada.*\r?\n/m, '') // 23 → 24 (y rehace v_pago_liquidable)
    .replace(/CREATE VIEW v_pago_liquidable AS[\s\S]*?\) x;/, '')
    .replace(/,\s*\n\s*tope\s+INTEGER CHECK [^]*?(?=\n\) STRICT;)/, '') // 32 → 33 y 33 → 34
    .replace(/saldo_final_ars\s+INTEGER NOT NULL,\s*\r?\n\s*saldo_final_usd\s+INTEGER NOT NULL,/, 'saldo_final INTEGER NOT NULL,');
  assert.notEqual(v1, actual);
  const ruta = join(temporal(t), 'v1.db');
  const vieja = new DatabaseSync(ruta);
  vieja.exec(`${v1}; PRAGMA user_version = 1;`);
  vieja.close();

  const forma = (db: DatabaseSync) => JSON.stringify(db.prepare(`
    SELECT s.type, s.name, (SELECT group_concat(c.name || ':' || c."notnull", ',') FROM
      (SELECT name, "notnull" FROM pragma_table_info(s.name) ORDER BY name) c) AS columnas
    FROM sqlite_schema s WHERE s.name NOT LIKE 'sqlite_%' ORDER BY s.type, s.name`).all());
  const migrada = abrirDb(ruta);
  const nueva = abrirDb(':memory:');
  assert.equal((migrada.prepare('PRAGMA user_version').get() as any).user_version, VERSION_ESQUEMA);
  assert.equal(forma(migrada), forma(nueva));
  migrada.close();
});

test('una base del esquema 1 conserva sus datos al migrar', (t) => {
  const ruta = join(temporal(t), 'v1.db');
  const v1 = new DatabaseSync(ruta);
  v1.exec(`CREATE TABLE depto (id INTEGER PRIMARY KEY, codigo TEXT, nombre TEXT, direccion TEXT, tipologia TEXT, estado TEXT, propietario_id INTEGER,
             comision_pct REAL, tipo_administracion TEXT, horas_limpieza_prom REAL, tarifa_base_override INTEGER, adicional_huesped_override INTEGER,
             cm_fee_usd_override INTEGER, stays_listing_id TEXT, id_alquiler_argentina TEXT, id_booking TEXT, id_alohar TEXT) STRICT; -- lo tocan las migraciones 4 → 5, 7 → 8 y 28 → 29 (la rehace)
           CREATE TABLE propietario (id INTEGER PRIMARY KEY, moneda_liquidacion TEXT) STRICT; -- y la 5 → 6 (y la 12 → 13 la lee)
           CREATE TABLE reserva (id INTEGER PRIMARY KEY, sincronizada_en TEXT) STRICT; -- y la 6 → 7 (y la 21 → 22 los sellos)
           CREATE TABLE periodo (id INTEGER PRIMARY KEY, usd_cotizacion_fuente TEXT, fecha_cierre_reservas TEXT, estado TEXT, cerrado_en TEXT) STRICT; -- y la 8 → 9 (y la 13 → 14 las lee)
           CREATE TABLE movimiento (id INTEGER PRIMARY KEY, creado_en TEXT) STRICT; -- y la 11 → 12
           CREATE TABLE liquidacion (id INTEGER PRIMARY KEY, depto_id INTEGER, conversion_ars INTEGER NOT NULL, saldo_final INTEGER NOT NULL, calculada_en TEXT) STRICT;
           CREATE TABLE sincronizacion (id INTEGER PRIMARY KEY, iniciada_en TEXT, terminada_en TEXT) STRICT;
           CREATE TABLE auditoria (id INTEGER PRIMARY KEY, fecha TEXT NOT NULL, pc TEXT NOT NULL, tabla TEXT NOT NULL, registro_id INTEGER,
             accion TEXT NOT NULL, antes_json TEXT, despues_json TEXT) STRICT; -- y la 15 → 16 la rehace
           CREATE TABLE medio_pago (id INTEGER PRIMARY KEY, descuenta_comision INTEGER NOT NULL DEFAULT 0) STRICT; -- y la 23 → 24 (y su vista)
           CREATE TABLE pago (id INTEGER PRIMARY KEY, medio_pago_id INTEGER, tipo TEXT, estado TEXT, descripcion TEXT, importe INTEGER, comision INTEGER) STRICT;
           CREATE TABLE concepto (id INTEGER PRIMARY KEY, nombre TEXT) STRICT; -- y la 30 → 31
           INSERT INTO auditoria VALUES (1, '2026-04-02 10:00:00', 'PC-1', 'movimiento', 1, 'alta', NULL, '{}');
           INSERT INTO propietario VALUES (1, 'ARS');
           INSERT INTO depto(id, codigo, nombre, estado, propietario_id, comision_pct, tipo_administracion) VALUES
             (1, 'AAA', 'Depto A', 'activo', 1, 0.2, 'integral'), (2, 'BBB', 'Depto B', 'pausado', 1, 0.2, 'integral');
           INSERT INTO liquidacion VALUES (1, 2, 0, 500, NULL); PRAGMA user_version = 1;`);
  v1.close();
  const db = abrirDb(ruta);
  assert.deepEqual({ ...(db.prepare('SELECT saldo_final_ars, saldo_final_usd, conversion_usd FROM liquidacion').get() as any) },
    { saldo_final_ars: 500, saldo_final_usd: 0, conversion_usd: 0 });
  // 28 → 29: todo lo que no es activo queda inactivo, y la liquidación sigue apuntando a su depto.
  assert.deepEqual(db.prepare('SELECT codigo, estado FROM depto ORDER BY id').all().map((x: any) => `${x.codigo}: ${x.estado}`), ['AAA: activo', 'BBB: inactivo']);
  assert.equal((db.prepare('SELECT d.codigo FROM liquidacion l JOIN depto d ON d.id = l.depto_id').get() as any).codigo, 'BBB');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((db.prepare('PRAGMA foreign_keys').get() as any).foreign_keys, 1);
  assert.equal((db.prepare('SELECT pc FROM auditoria').get() as any).pc, 'PC-1');
  assert.equal((db.prepare('SELECT fecha FROM auditoria').get() as any).fecha, '2026-04-02T10:00:00-03:00'); // 21 → 22
  db.close();
});

test('si una migración falla, la base queda como estaba', (t) => {
  const ruta = join(temporal(t), 'v1-rara.db');
  const v1 = new DatabaseSync(ruta);
  // Sin la columna saldo_final: el RENAME de la migración 1 → 2 falla.
  v1.exec(`CREATE TABLE liquidacion (id INTEGER PRIMARY KEY, otra INTEGER) STRICT; PRAGMA user_version = 1;`);
  v1.close();
  assert.throws(() => abrirDb(ruta), /saldo_final/);
  const db = new DatabaseSync(ruta);
  assert.equal((db.prepare('PRAGMA user_version').get() as any).user_version, 1);
  assert.equal((db.prepare(`SELECT group_concat(name) c FROM pragma_table_info('liquidacion')`).get() as any).c, 'id,otra');
  db.close();
});

test('el backup conserva solo las últimas copias', (t) => {
  const db = abrirDb(':memory:');
  const carpeta = temporal(t);
  for (let i = 0; i < MAX_BACKUPS + 2; i++) hacerBackup(db, carpeta, new Date(2026, 0, 1, 0, 0, i));
  const copias = readdirSync(carpeta).sort();
  assert.equal(copias.length, MAX_BACKUPS);
  assert.equal(copias[0], 'hornera-2026-01-01T00-00-02-000.db');
});

test('el ticket de acceso de ARCA no viaja en el backup', (t) => {
  const db = abrirDb(':memory:');
  db.prepare(`INSERT INTO configuracion(clave, valor) VALUES ('arca.ta.wsfe.homologacion.20111111112', '{"token":"T0K3N"}'), ('pdf.carpeta', 'x')`).run();
  const ruta = hacerBackup(db, temporal(t));
  const copia = new DatabaseSync(ruta);
  assert.deepEqual(copia.prepare('SELECT clave FROM configuracion ORDER BY clave').all().map((f) => f.clave), ['pdf.carpeta']);
  copia.close();
  assert.equal(readFileSync(ruta).includes('T0K3N'), false);
  assert.equal(db.prepare(`SELECT count(*) n FROM configuracion WHERE clave LIKE 'arca.ta.%'`).get()!.n, 1);
});

test('si la carpeta de backup configurada falla o es de otra PC, la copia queda en la por defecto', (t) => {
  const db = abrirDb(':memory:');
  const tmp = temporal(t);
  const porDefecto = join(tmp, 'backups');
  const configurar = (carpeta: string) => db.prepare(`INSERT OR REPLACE INTO configuracion(clave, valor) VALUES ('backup.carpeta', ?)`).run(carpeta);

  const noEsCarpeta = join(tmp, 'drive');
  writeFileSync(noEsCarpeta, ''); // un archivo donde debería haber una carpeta
  configurar(noEsCarpeta);
  assert.throws(() => respaldar(db, porDefecto), (e: Error) => e.message.includes(porDefecto));
  assert.equal(readdirSync(porDefecto).length, 1);

  configurar('\\\\servidor\\backups'); // \\servidor\backups: no se toca la red
  assert.throws(() => respaldar(db, porDefecto), (e: Error) => e.message.includes('otras PCs de la red') && e.message.includes(porDefecto));
  assert.equal(readdirSync(porDefecto).length, 2);
  const error = () => db.prepare(`SELECT valor FROM configuracion WHERE clave = 'backup.error'`).get() as { valor: string } | undefined;
  assert.match(error()!.valor, /otras PCs de la red/); // para la campanita (avisos.ts)

  db.prepare(`DELETE FROM configuracion WHERE clave = 'backup.carpeta'`).run();
  assert.match(respaldar(db, porDefecto), /hornera-.*\.db$/); // sin configurar: va directo a la por defecto
  assert.equal(error(), undefined); // la que anduvo borra la falla
});

test('elegir la carpeta de las copias: se guarda solo si la copia de prueba anda', (t) => {
  const db = abrirDb(':memory:');
  const tmp = temporal(t);
  const porDefecto = join(tmp, 'backups');
  const drive = join(tmp, 'drive');

  const r = elegirCarpeta(db, ` ${drive} `);
  assert.equal(r.carpeta, drive);
  assert.equal(readdirSync(drive).length, 1); // la copia de prueba
  assert.deepEqual(carpetaBackups(db, porDefecto), { carpeta: drive, porDefecto, configurada: true });
  assert.ok(respaldar(db, porDefecto).startsWith(drive));

  const noEsCarpeta = join(tmp, 'archivo');
  writeFileSync(noEsCarpeta, '');
  for (const [ruta, error] of [['\\\\otra-pc\\copias', /otras PCs de la red/], ['copias', /ruta completa/], [noEsCarpeta, /No se pudo hacer una copia/]] as const) {
    assert.throws(() => elegirCarpeta(db, ruta), error);
    assert.equal(carpetaBackups(db, porDefecto).carpeta, drive); // la anterior sigue
  }

  assert.deepEqual(elegirCarpeta(db, ''), { carpeta: null });
  assert.deepEqual(carpetaBackups(db, porDefecto), { carpeta: porDefecto, porDefecto, configurada: false });
  assert.ok(respaldar(db, porDefecto).startsWith(porDefecto));
});

test('últimas copias: las 5 más nuevas primero; sin carpeta, ninguna', (t) => {
  const db = abrirDb(':memory:');
  const carpeta = temporal(t);
  for (let i = 0; i < 7; i++) hacerBackup(db, carpeta, new Date(2026, 0, 1, 0, 0, i));
  const copias = ultimasCopias(carpeta);
  assert.equal(copias.length, 5);
  assert.equal(copias[0].archivo, 'hornera-2026-01-01T00-00-06-000.db');
  assert.ok(copias[0].bytes > 0);
  assert.deepEqual(ultimasCopias(join(carpeta, 'no-existe')), []);
});

test('copias de seguridad por la API: carpeta en uso, elegir otra y hacer una copia', async (t) => {
  const db = abrirDb(':memory:');
  const tmp = temporal(t);
  const porDefecto = join(tmp, 'backups');
  await conApi(db, async (base) => {
    const estado = async () => (await fetch(`${base}/api/backup`)).json();
    assert.deepEqual(await estado(), { carpeta: porDefecto, porDefecto, configurada: false, copias: [] });
    const poner = (carpeta: string) => fetch(`${base}/api/backup/carpeta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ carpeta }) });
    assert.equal((await poner('\\\\otra-pc\\copias')).status, 400);
    assert.equal((await poner(join(tmp, 'drive'))).status, 200);
    assert.equal((await fetch(`${base}/api/backup`, { method: 'POST' })).status, 200);
    const e = await estado();
    assert.equal(e.carpeta, join(tmp, 'drive'));
    assert.equal(e.copias.length, 2); // la de prueba y la de "hacer una copia ahora"
  }, { carpetaBackups: porDefecto });
  await conApi(db, async (base) => assert.equal((await fetch(`${base}/api/backup`)).status, 404)); // sin carpeta, no hay rutas
});

test('restaurar una copia y borrar toda la base: copia previa, se aplica al reiniciar', async (t) => {
  const tmp = temporal(t);
  const rutaDb = join(tmp, 'hornera.db');
  const porDefecto = join(tmp, 'backups');
  const propietarios = () => { const d = abrirDb(rutaDb); try { return d.prepare('SELECT nombre FROM propietario').all().map((f) => f.nombre); } finally { d.close(); } };
  let db = abrirDb(rutaDb);
  db.exec(`INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
           INSERT INTO configuracion(clave, valor) VALUES ('pdf.carpeta', 'x'), ('arca.ta.wsfe.x', 'T');
           INSERT INTO terminal(nombre, token_hash, creada_en) VALUES ('PC-2', 'h', '2026-01-01')`);
  const copia = hacerBackup(db, join(tmp, 'drive'));
  db.exec(`INSERT INTO propietario(nombre) VALUES ('Propietario Dos')`);

  // Lo que no es una base de Hornera no se deja pendiente.
  const ajena = join(tmp, 'ajena.db');
  new DatabaseSync(ajena).close();
  writeFileSync(join(tmp, 'texto.db'), 'hola');
  for (const f of [ajena, join(tmp, 'texto.db')]) assert.throws(() => prepararRestauracion(f, rutaDb), /no se puede restaurar/);
  aplicarRestauracion(rutaDb); // nada pendiente: no hace nada

  let reinicios = 0;
  let elegido: string | undefined = copia;
  const sistema = { rutaDb, elegirArchivo: async () => elegido, guardarComo: async () => undefined, reiniciar: () => { reinicios++; } };
  const post = async (base: string, ruta: string, body = {}) => (await fetch(`${base}/api/backup/${ruta}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await conApi(db, async (base) => {
    elegido = undefined;
    assert.deepEqual(await post(base, 'restaurar'), { cancelado: true });
    elegido = copia;
    assert.match((await post(base, 'restaurar')).copia, /backups[\\/]antes-de-reemplazar-.*\.db$/); // copia de la actual, fuera de la rotación
    assert.deepEqual(ultimasCopias(porDefecto), []);
    assert.match((await post(base, 'borrar-todo', { confirmacion: 'borrar' })).error, /BORRAR/);
    await new Promise((ok) => setTimeout(ok, 600));
  }, { carpetaBackups: porDefecto, sistema });
  assert.equal(reinicios, 1);
  db.close();
  aplicarRestauracion(rutaDb);
  assert.deepEqual(propietarios(), ['Propietario Uno']);

  db = abrirDb(rutaDb);
  prepararBaseVacia(db, rutaDb);
  db.close();
  aplicarRestauracion(rutaDb);
  db = abrirDb(rutaDb);
  assert.deepEqual(db.prepare('SELECT nombre FROM propietario').all(), []);
  assert.deepEqual(db.prepare('SELECT clave FROM configuracion ORDER BY clave').all().map((f) => f.clave), ['pdf.carpeta']); // el ticket de la copia restaurada ya no estaba
  assert.equal(db.prepare('SELECT count(*) n FROM terminal').get()!.n, 1);
  db.close();
});

test('ajustes de una reserva y cotización del período: validan y quedan en la auditoría', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-04', '2026-04-01', '2026-05-01');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`UPDATE periodo SET estado = 'cerrado' WHERE mes = '2026-04';
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);
    INSERT INTO reserva(codigo, depto_id, llegada, salida, moneda, raw_json, sincronizada_en) VALUES ('R1', 1, '2026-05-02', '2026-05-04', 'ARS', '{}', 'x');`);
  return conApi(db, async (base) => {
    const json = { 'Content-Type': 'application/json' };
    const enviar = (ruta: string, cuerpo: unknown) => fetch(`${base}/api/${ruta}`, { method: 'PUT', headers: json, body: JSON.stringify(cuerpo) });
    const ajustes = { ajuste_ars: -50000, ajuste_usd: 0, ajuste_comision_ars: 1000, ajuste_comision_usd: 0, observacion: ' descuento ', excluida: 0 };

    assert.equal((await enviar('reservas/1', { ...ajustes, ajuste_ars: 1.5 })).status, 400); // centavos enteros
    assert.equal((await enviar('reservas/99', ajustes)).status, 404);
    // Reserva que viene de abril (cerrado): sus ajustes ya están en esa liquidación.
    db.exec(`INSERT INTO reserva(codigo, depto_id, llegada, salida, moneda, raw_json, sincronizada_en) VALUES ('R0', 1, '2026-04-29', '2026-05-02', 'ARS', '{}', 'x')`);
    const cerrada = await enviar('reservas/2', ajustes);
    assert.equal(cerrada.status, 400);
    assert.match((await cerrada.json()).error, /parte del mes cerrado 2026-04/);
    assert.equal((await enviar('reservas/1', ajustes)).status, 200);
    const r = db.prepare(`SELECT ajuste_ars, ajuste_comision_ars, observacion FROM reserva WHERE id = 1`).get() as any;
    assert.deepEqual({ ...r }, { ajuste_ars: -50000, ajuste_comision_ars: 1000, observacion: 'descuento' });

    assert.equal((await enviar('periodos/2026-05/cotizacion', { cotizacion: -1 })).status, 400);
    assert.equal((await enviar('periodos/2026-04/cotizacion', { cotizacion: 1500 })).status, 400); // cerrado
    assert.equal((await enviar('periodos/2026-05/cotizacion', { cotizacion: 1500 })).status, 200);
    assert.equal((db.prepare(`SELECT usd_cotizacion FROM periodo WHERE mes = '2026-05'`).get() as any).usd_cotizacion, 1500);

    const auditoria = db.prepare(`SELECT tabla, accion FROM auditoria ORDER BY id`).all().map((a: any) => `${a.tabla}:${a.accion}`);
    assert.deepEqual(auditoria, ['reserva:modificacion', 'periodo:modificacion']);

    const liq = await (await fetch(`${base}/api/liquidacion?mes=2026-05`)).json();
    assert.deepEqual(liq.deptos.map((d: any) => d.codigo), ['AAA']);
    assert.equal((await fetch(`${base}/api/liquidacion?mes=2030-01`)).status, 400);
  });
});

test('variables operativas del mes y del depto: validan, solo mes abierto y quedan en la auditoría', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-04', '2026-04-01', '2026-05-01');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`UPDATE periodo SET estado = 'cerrado' WHERE mes = '2026-04';
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);`);
  return conApi(db, async (base) => {
    const enviar = (ruta: string, cuerpo: unknown) => fetch(`${base}/api/${ruta}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });

    assert.equal((await enviar('periodos/2026-05/parametros', { servicio_limpieza: 1.5 })).status, 400); // centavos enteros
    assert.equal((await enviar('periodos/2026-05/parametros', { noches_tramo_1: 0 })).status, 400);
    assert.equal((await enviar('periodos/2026-05/parametros', { usd_descuento_pct: 1 })).status, 400); // cambio 0
    assert.equal((await enviar('periodos/2026-05/parametros', { estado: 'cerrado' })).status, 400); // campo ajeno: nada que guardar
    assert.equal((await enviar('periodos/2026-04/parametros', { servicio_limpieza: 500000 })).status, 400); // cerrado
    assert.equal((await enviar('periodos/2026-05/parametros', { servicio_limpieza: 500000, usd_descuento_pct: 0.05 })).status, 200);
    const p = await (await fetch(`${base}/api/periodos/2026-05/parametros`)).json();
    assert.deepEqual([p.servicio_limpieza, p.usd_descuento_pct, p.tarifa_base], [500000, 0.05, 1]);

    assert.equal((await enviar('deptos/1', { comision_pct: 1.2 })).status, 400);
    assert.equal((await enviar('deptos/1', { comision_pct: 0.18, tarifa_base_override: 900000 })).status, 200);
    assert.equal((await enviar('deptos/1', { tarifa_base_override: null })).status, 200); // vuelve a la del mes
    const d = db.prepare(`SELECT comision_pct, tarifa_base_override FROM depto WHERE id = 1`).get() as any;
    assert.deepEqual({ ...d }, { comision_pct: 0.18, tarifa_base_override: null });

    // Estado a mano: queda marcado como manual para que "traer mes" no lo cambie.
    assert.equal((await enviar('deptos/1/estado', { estado: 'pausado' })).status, 400); // solo activo o inactivo
    assert.equal((await enviar('deptos/9/estado', { estado: 'inactivo' })).status, 400);
    assert.equal((await enviar('deptos/1/estado', { estado: 'inactivo' })).status, 200);
    assert.deepEqual({ ...(db.prepare(`SELECT estado, estado_manual FROM depto WHERE id = 1`).get() as any) }, { estado: 'inactivo', estado_manual: 1 });

    const auditoria = db.prepare(`SELECT tabla, antes_json, despues_json FROM auditoria ORDER BY id`).all() as any[];
    assert.equal(auditoria.length, 4);
    assert.deepEqual(JSON.parse(auditoria[3].despues_json), { estado: 'inactivo', estado_manual: 1 });
    assert.deepEqual(JSON.parse(auditoria[0].antes_json), { servicio_limpieza: 1, usd_descuento_pct: 0.06 });
  });
});

test('cotización: "Pedir a la API" pisa la manual; API caída da 502', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`UPDATE periodo SET usd_cotizacion = 1400, usd_cotizacion_fuente = 'manual'`);
  let caida = false;
  const fetchDolar = (async () => (caida ? Promise.reject(new Error('fetch failed')) : Response.json({ venta: 1612.31 }))) as unknown as typeof fetch;
  return conApi(db, async (base) => {
    const traer = (mes: string) => fetch(`${base}/api/periodos/${mes}/cotizacion/traer`, { method: 'POST' });
    const r = await traer('2026-05');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).cotizacion, 1612.31);
    const [p] = await (await fetch(`${base}/api/periodos`)).json();
    assert.equal(p.usd_cotizacion_fuente, 'api');
    assert.ok(p.usd_cotizacion_fecha);
    caida = true;
    assert.equal((await traer('2026-05')).status, 502);
    assert.equal((await traer('2030-01')).status, 400);
  }, { fetchDolar });
});

test('cuentas, medios de pago y movimientos por la API', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`INSERT INTO medio_pago(stays_id, nombre, tipo_stays, moneda) VALUES ('mp', 'MP', 'mercadopago', 'ARS')`);
  return conApi(db, async (base) => {
    const json = { 'Content-Type': 'application/json' };
    const pedir = (metodo: string, ruta: string, cuerpo?: unknown) =>
      fetch(`${base}/api/${ruta}`, { method: metodo, headers: json, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });

    assert.equal((await pedir('POST', 'cuentas', { nombre: 'Banco Prueba', moneda: 'ARS' })).status, 200);
    assert.equal((await pedir('POST', 'cuentas', { nombre: 'Dólares Prueba', moneda: 'USD' })).status, 200);
    assert.match((await (await pedir('POST', 'cuentas', { nombre: 'banco prueba', moneda: 'ARS' })).json()).error, /Ya existe/);

    // El medio de pago en ARS no se asocia a una cuenta en USD.
    assert.match((await (await pedir('PUT', 'medios-pago/1', { cuenta_id: 2, moneda: 'ARS', descuenta_comision: 1 })).json()).error, /es en USD/);
    assert.equal((await pedir('PUT', 'medios-pago/1', { cuenta_id: 1, moneda: 'ARS', descuenta_comision: 1 })).status, 200);
    // % de comisión estimada: de 0 a 50 %; sin mandarlo queda el que tenía.
    for (const malo of [-0.01, 0.6, '0.08']) {
      assert.match((await (await pedir('PUT', 'medios-pago/1', { cuenta_id: 1, moneda: 'ARS', descuenta_comision: 1, comision_pct: malo })).json()).error, /de 0 a 50 %/);
    }
    assert.equal((await pedir('PUT', 'medios-pago/1', { cuenta_id: 1, moneda: 'ARS', descuenta_comision: 1, comision_pct: 0.085 })).status, 200);
    assert.equal((await pedir('PUT', 'medios-pago/1', { cuenta_id: 1, moneda: 'ARS', descuenta_comision: 1 })).status, 200);
    assert.equal((await (await pedir('GET', 'medios-pago')).json()).find((m: any) => m.id === 1).comision_pct, 0.085);

    const mov = { mes: '2026-05', fecha: '2026-05-03', depto: null, tipo: 'saldo_inicial', concepto: null, detalle: 'Saldo al empezar', importe_ars: 100000, importe_usd: 0, cuenta_id: 1 };
    assert.match((await (await pedir('POST', 'movimientos', { ...mov, importe_ars: 0 })).json()).error, /Falta el importe/);
    assert.equal((await pedir('POST', 'movimientos', mov)).status, 200);
    const lista = await (await fetch(`${base}/api/movimientos?mes=2026-05`)).json();
    assert.deepEqual(lista.map((m: any) => [m.tipo, m.cuenta, m.importe_ars]), [['saldo_inicial', 'Banco Prueba', 100000]]);
    const cuentas = await (await fetch(`${base}/api/cuentas`)).json();
    assert.deepEqual(cuentas.map((c: any) => [c.nombre, c.saldo]), [['Banco Prueba', 100000], ['Dólares Prueba', 0]]);
  });
});

test('ficha del depto y vencimientos por la API', () => {
  const db = abrirDb(':memory:');
  db.exec(`INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('OVL', 'Hornera Lagos', 1);`);
  return conApi(db, async (base) => {
    const pedir = (metodo: string, ruta: string, cuerpo?: unknown) => fetch(`${base}/api/${ruta}`,
      { method: metodo, headers: { 'Content-Type': 'application/json' }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });

    const { id } = await (await pedir('POST', 'deptos/1/ficha/claves', { nombre: 'Wifi', clave: 'demo-1' })).json();
    assert.equal((await pedir('PUT', `ficha/claves/${id}`, { nombre: 'Wifi', clave: 'demo-2' })).status, 200);
    assert.deepEqual((await (await pedir('GET', 'deptos/1/ficha')).json()).claves.map((c: any) => c.clave), ['demo-2']);
    assert.equal((await pedir('DELETE', `ficha/claves/${id}`, {})).status, 200);
    assert.deepEqual((await (await pedir('GET', 'deptos/1/ficha')).json()).claves, []);

    const mal = await pedir('GET', 'vencimientos?mes=2026-13');
    assert.equal(mal.status, 400);
    assert.match((await mal.json()).error, /Mes inválido/);
    const lista = await pedir('POST', 'deptos/1/ficha/propietario', {});
    assert.equal(lista.status, 400);
    assert.match((await lista.json()).error, /No existe la lista/);
  });
});

test('migración 31 → 32: el comprobante de cada movimiento sigue ligado y los sueltos quedan sueltos (plan 091)', (t) => {
  const ruta = join(temporal(t), 'vieja.db');
  const vieja = new DatabaseSync(ruta);
  // El esquema 31 es el actual con el comprobante como columna de adjunto (un movimiento por comprobante) y sin el tope del emisor.
  vieja.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .replace(/CREATE TABLE adjunto_movimiento \([^;]*;|CREATE INDEX ix_adjunto_mov_[^;]*;/g, '')
    .replace(/(\n\s*bytes\s+INTEGER NOT NULL,)/, '$1\n    movimiento_id INTEGER REFERENCES movimiento(id) ON DELETE SET NULL,')
    .replace(/,\s*\n\s*tope\s+INTEGER CHECK [^]*?(?=\n\) STRICT;)/, '') // 32 → 33 y 33 → 34
    .replace(/CREATE TABLE tercero \([^;]*;/, '') // 34 → 35 (comprobante ya tiene la forma nueva: la migración lo copia igual)
    + `CREATE INDEX ix_adjunto_movimiento ON adjunto(movimiento_id);
    INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, costo_hora_limpieza, servicio_limpieza,
      servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base, adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd)
      VALUES ('2026-04','2026-04-01','2026-05-01','2026-04-28','2026-05-10',1,1,1,1,1,1,1,1,1,1,0);
    INSERT INTO movimiento(periodo_id, fecha, tipo, importe_ars, creado_en) VALUES (1, '2026-04-02', 'gasto', -1, 'x');
    INSERT INTO adjunto(nombre, tipo, datos, bytes, movimiento_id, creado_en) VALUES ('ticket.pdf', 'application/pdf', x'00', 1, 1, '2026-04-02T10:00:00-03:00');
    INSERT INTO adjunto(nombre, tipo, datos, bytes, movimiento_id, creado_en) VALUES ('suelto.pdf', 'application/pdf', x'00', 1, NULL, '2026-04-03T10:00:00-03:00');
    PRAGMA user_version = 31;`);
  vieja.close();

  const db = abrirDb(ruta);
  assert.deepEqual(db.prepare('SELECT adjunto_id, movimiento_id, vinculado_en FROM adjunto_movimiento').all().map((x) => ({ ...x })),
    [{ adjunto_id: 1, movimiento_id: 1, vinculado_en: '2026-04-02T10:00:00-03:00' }]);
  assert.equal((db.prepare('SELECT count(*) n FROM adjunto').get() as { n: number }).n, 2);
  db.close();
});

test('migración 34 → 35: las facturas de pagos pasan igual y después entra una factura libre (plan 095)', (t) => {
  const ruta = join(temporal(t), 'vieja.db');
  const vieja = new DatabaseSync(ruta);
  // El esquema 34 es el actual sin tercero y con el comprobante de antes: atado a un pago, siempre de servicios.
  const actual = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(/CREATE TABLE tercero \([^;]*;/, '');
  const nueva = actual.match(/CREATE TABLE comprobante \([^;]*;/)![0];
  const v34 = nueva
    .replace(/^\s*(tercero_id|concepto|descripcion) .*\r?\n/gm, '')
    .replace(/,\s*\n\s*-- Servicios lleva[^]*?(?=\n\) STRICT;)/, '')
    .replace(/^(\s*(periodo_id|depto_id|propietario_id|movimiento_id)\s+INTEGER) REFERENCES/gm, '$1 NOT NULL REFERENCES')
    .replace(/^(\s*serv_(desde|hasta)\s+TEXT) /gm, '$1    NOT NULL ');
  assert.notEqual(v34, nueva);
  vieja.exec(actual.replace(nueva, v34) + `
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);
    INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, costo_hora_limpieza, servicio_limpieza,
      servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base, adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd)
      VALUES ('2026-04','2026-04-01','2026-05-01','2026-04-28','2026-05-10',1,1,1,1,1,1,1,1,1,1,0);
    INSERT INTO movimiento(periodo_id, fecha, depto_id, tipo, importe_ars, creado_en) VALUES (1, '2026-05-10', 1, 'liquidacion', -100000, 'x');
    INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta) VALUES ('Emisor Uno', 'Emisor Uno', '20111111112', 'monotributista', 3);
    INSERT INTO comprobante(id, periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta, numero, cae, cae_vencimiento,
      fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, asociado_id, creado_en) VALUES
      (7, 1, 1, 1, 1, 1, 11, 3, 1, '75123456789012', '2026-05-20', '2026-05-10', '2026-04-01', '2026-04-30', 20000, '{}', 'aprobado', 'produccion', NULL, 'x'),
      (9, 1, 1, 1, 1, 1, 13, 3, 1, '75123456789013', '2026-05-21', '2026-05-11', '2026-04-01', '2026-04-30', 20000, '{}', 'aprobado', 'produccion', 7, 'x');
    PRAGMA user_version = 34;`);
  vieja.close();

  const db = abrirDb(ruta);
  assert.deepEqual(db.prepare('SELECT id, movimiento_id, concepto, asociado_id, serv_desde FROM comprobante ORDER BY id').all().map((x) => ({ ...x })), [
    { id: 7, movimiento_id: 1, concepto: 2, asociado_id: null, serv_desde: '2026-04-01' },
    { id: 9, movimiento_id: 1, concepto: 2, asociado_id: 7, serv_desde: '2026-04-01' },
  ]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.exec(`INSERT INTO tercero(razon_social, doc_tipo, doc_nro, condicion_iva, creado_en) VALUES ('Empresa Ficticia SA', 80, '30111111118', 'responsable_inscripto', 'x');
    INSERT INTO comprobante(tercero_id, emisor_id, cbte_tipo, concepto, punto_venta, fecha, importe, descripcion, receptor_json, estado, ambiente, creado_en)
      VALUES (1, 1, 11, 1, 3, '2026-05-12', 5000, 'Limpieza extra', '{}', 'rechazado', 'produccion', 'x')`);
  db.close();
});

test('migración 21 → 22: los sellos pasan a ISO con offset y los UTC a hora local', (t) => {
  const ruta = join(temporal(t), 'vieja.db');
  const vieja = new DatabaseSync(ruta);
  // El esquema 21 es el actual sin lo de la migración 22 → 23 (propuestas, adjuntos y la marca "con IA") ni las tarjetas (25 → 26) ni los mails (26 → 27).
  vieja.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')
    .replace(/CREATE TABLE (propuesta_ia|adjunto|adjunto_movimiento|tarjeta_resumen|consumo_tarjeta|envio_mail|contacto_whatsapp|mensaje_whatsapp) \([^;]*;|CREATE INDEX ix_(propuesta_ia|adjunto|consumo|envio_mail|mensaje_whatsapp)_[^;]*;/g, '')
    .replace(/despues_json TEXT,\s*\r?\n\s*con_ia .*\r?\n/, 'despues_json TEXT\n')
    .replace(/^\s*comision_pct\s+REAL .*-- estimada.*\r?\n/m, '')
    .replace(/^\s*estado_manual .*\r?\n/m, '') // 27 → 28
    .replace(/^\s*(-- 1 = sus gastos de depto van a Costos|es_costo |-- Gasto que va a Costos|-- Marcar un concepto después).*\r?\n/gm, '') // 30 → 31
    .replace(/CREATE TRIGGER tr_mov_es_costo_[\s\S]*?END;/g, '')
    .replace(/CREATE VIEW v_pago_liquidable AS[\s\S]*?\) x;/, '')
    .replace(/,\s*\n\s*tope\s+INTEGER CHECK [^]*?(?=\n\) STRICT;)/, '') // 32 → 33 y 33 → 34
    .replace(/CREATE TABLE tercero \([^;]*;/, '')); // 34 → 35
  vieja.exec(`
    INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, costo_hora_limpieza, servicio_limpieza,
      servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base, adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd)
      VALUES ('2026-04','2026-04-01','2026-05-01','2026-04-28','2026-05-10',1,1,1,1,1,1,1,1,1,1,0);
    INSERT INTO movimiento(periodo_id, fecha, tipo, importe_ars, creado_en) VALUES (1, '2026-04-02', 'gasto', -1, '2026-05-20 15:00:00');
    INSERT INTO movimiento(periodo_id, fecha, tipo, importe_ars, creado_en) VALUES (1, '2026-04-03', 'gasto', -1, '2026-05-21 10:00:00');
    UPDATE periodo SET estado = 'cerrado', cerrado_en = '2026-05-20 15:00:00';
    INSERT INTO auditoria(fecha, pc, tabla, registro_id, accion, despues_json) VALUES ('2026-05-20 15:00:00', 'PC Uno', 'periodo', 1, 'alta', '{"importacion":"excel"}');
    INSERT INTO terminal(nombre, token_hash, creada_en) VALUES ('Terminal Uno', 'h', '2026-06-01 09:30:00');
    INSERT INTO conversacion_ia(pc, titulo, mensajes_json, creada_en, actualizada_en) VALUES ('PC Uno', 'x', '[]', '2026-10-01T02:30:00.000Z', '2026-10-01T02:30:00.000Z');
    PRAGMA user_version = 21;`);
  vieja.close();

  const db = abrirDb(ruta);
  const uno = (sql: string) => Object.values(db.prepare(sql).get()!)[0];
  assert.equal(uno('SELECT creado_en FROM movimiento WHERE id = 1'), '2026-05-20T12:00:00-03:00'); // Excel: era UTC
  assert.equal(uno('SELECT creado_en FROM movimiento WHERE id = 2'), '2026-05-21T10:00:00-03:00'); // ya era local
  assert.equal(uno('SELECT cerrado_en FROM periodo'), '2026-05-20T12:00:00-03:00');
  assert.equal(uno('SELECT estado FROM periodo'), 'cerrado');
  assert.equal(uno('SELECT fecha FROM auditoria'), '2026-05-20T12:00:00-03:00');
  assert.equal(uno('SELECT creada_en FROM terminal'), '2026-06-01T09:30:00-03:00');
  assert.equal(uno('SELECT revocada_en FROM terminal'), null);
  assert.equal(uno('SELECT creada_en FROM conversacion_ia'), '2026-09-30T23:30:00-03:00');
  db.close();
});

test('sello: ISO 8601 con el offset de la PC, que vuelve al mismo instante', () => {
  const d = new Date(2026, 9, 24, 15, 30, 5);
  const s = sello(d);
  assert.match(s, /^2026-10-24T15:30:05[+-]\d\d:\d\d$/);
  assert.equal(Date.parse(s), d.getTime());
});

test('lo guardado desde "Editar" de una tarjeta del asistente queda "con IA" y la propuesta, editada (plan 068)', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`INSERT INTO configuracion(clave, valor) VALUES ('pc.nombre', 'PC Uno');
           INSERT INTO conversacion_ia(pc, titulo, mensajes_json, creada_en, actualizada_en) VALUES ('PC Uno', 'x', '[]', 'x', 'x'), ('Otra PC', 'y', '[]', 'x', 'x');
           INSERT INTO propuesta_ia(conversacion_id, tipo, accion, datos_json, creada_en) VALUES (1, 'movimiento', 'alta', '{}', 'x'), (2, 'movimiento', 'alta', '{}', 'x')`);
  return conApi(db, async (base) => {
    const mov = { mes: '2026-05', fecha: '2026-05-03', depto: null, tipo: 'gasto', concepto: 'Viáticos', detalle: null, importe_ars: -100000, importe_usd: 0, cuenta_id: null };
    const guardar = (headers: Record<string, string>) =>
      fetch(`${base}/api/movimientos`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(mov) });
    assert.equal((await guardar({})).status, 200);
    assert.equal((await guardar({ 'X-Hornera-Ia': '1' })).status, 200);
    assert.equal((await guardar({ 'X-Hornera-Ia': '2' })).status, 200); // la propuesta es de otra PC: no se marca (plan 069)
    const filas = await (await fetch(`${base}/api/auditoria?mes=${sello().slice(0, 7)}`)).json();
    assert.deepEqual(filas.filter((f: any) => f.tipo === 'Movimiento').map((f: any) => f.conIa), [true, true, false]); // la más nueva primero
    assert.deepEqual((db.prepare('SELECT estado FROM propuesta_ia ORDER BY id').all() as any[]).map((p) => p.estado), ['editada', 'pendiente']);
  });
});

test('comprobantes por la API: subir, vincular al movimiento y bajarlo con su tipo (plan 068)', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  return conApi(db, async (base) => {
    const subir = (cuerpo: Buffer) => fetch(`${base}/api/adjuntos?nombre=${encodeURIComponent('Ticket ñandú.pdf')}`,
      { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(cuerpo) });
    assert.match((await (await subir(Buffer.from('hola'))).json()).error, /Solo se pueden adjuntar/);
    const { id } = await (await subir(Buffer.from('%PDF-1.4 ficticio'))).json();
    const mov = { mes: '2026-05', fecha: '2026-05-03', depto: null, tipo: 'gasto', concepto: 'Viáticos', detalle: null, importe_ars: -1000, importe_usd: 0, cuenta_id: null, adjuntos: [id] };
    assert.equal((await fetch(`${base}/api/movimientos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mov) })).status, 200);
    assert.deepEqual((await (await fetch(`${base}/api/movimientos?mes=2026-05`)).json())[0].adjuntos, [{ id, nombre: 'Ticket ñandú.pdf' }]);
    const r = await fetch(`${base}/api/adjuntos/${id}`);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.match(r.headers.get('content-disposition') ?? '', /Ticket%20%C3%B1and%C3%BA\.pdf/);
    assert.equal(await r.text(), '%PDF-1.4 ficticio');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(`${base}/api/adjuntos/999`)).status, 404);
  });
});

test('comprobantes de un movimiento de un mes cerrado y adelantos del mes abierto, por la API (planes 091 y 092)', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  return conApi(db, async (base) => {
    const json = { 'Content-Type': 'application/json' };
    const mov = { mes: '2026-05', fecha: '2026-05-03', depto: null, tipo: 'gasto', concepto: 'Viáticos', detalle: null, importe_ars: -1000, importe_usd: 0, cuenta_id: null };
    const { id: movId } = await (await fetch(`${base}/api/movimientos`, { method: 'POST', headers: json, body: JSON.stringify(mov) })).json();
    const { id } = await (await fetch(`${base}/api/adjuntos?nombre=banco.pdf`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(Buffer.from('%PDF-1.4 ficticio')) })).json();
    const adelantos = await fetch(`${base}/api/transferencias/adelantos?mes=2026-05`);
    assert.equal(adelantos.status, 200);
    assert.ok(Array.isArray(await adelantos.json()));
    assert.match((await (await fetch(`${base}/api/transferencias/adelantos?mes=2030-01`)).json()).error, /No existe el período/);
    db.exec("UPDATE periodo SET estado = 'cerrado'");
    const poner = (cuerpo: unknown) => fetch(`${base}/api/movimientos/${movId}/adjuntos`, { method: 'PUT', headers: json, body: JSON.stringify(cuerpo) });
    assert.match((await (await poner({ adjuntos: 'x' })).json()).error, /lista de números/);
    assert.match((await (await poner({ adjuntos: [999] })).json()).error, /No existe el comprobante #999/);
    assert.equal((await poner({ adjuntos: [id] })).status, 200);
    assert.deepEqual((await (await fetch(`${base}/api/movimientos?mes=2026-05`)).json())[0].adjuntos, [{ id, nombre: 'banco.pdf' }]);
  });
});

test('confirmar y descartar tarjetas del asistente: guarda "con IA", una sola vez, solo esta PC y no pisa un cambio posterior (plan 068)', async () => {
  const { proponerMovimiento } = await import('./ia/propuestas.ts');
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`INSERT INTO configuracion(clave, valor) VALUES ('pc.nombre', 'PC Uno');
           INSERT INTO cuenta(nombre, moneda) VALUES ('Banco Prueba', 'ARS');
           INSERT INTO conversacion_ia(pc, titulo, mensajes_json, creada_en, actualizada_en) VALUES ('PC Uno', 'x', '[]', 'x', 'x'), ('PC Dos', 'y', '[]', 'x', 'x')`);
  const datos = { accion: 'alta', id: null, mes: '2026-05', fecha: '2026-05-03', depto: null, tipo: 'gasto', concepto: 'Viáticos', detalle: null,
    importe_centavos: -1000, moneda: 'ARS', cuenta: 'Banco Prueba', adjunto: null };
  const guardar = (conv: number, p: ReturnType<typeof proponerMovimiento>) => Number(db.prepare(`INSERT INTO propuesta_ia(conversacion_id, tipo, accion, datos_json, antes_json, creada_en)
    VALUES (?, ?, ?, ?, ?, 'x')`).run(conv, p.tipo, p.accion, JSON.stringify({ args: p.args, titulo: p.titulo, campos: p.campos }), p.antes && JSON.stringify(p.antes)).lastInsertRowid);
  const alta = guardar(1, proponerMovimiento(db, datos));
  const ajena = guardar(2, proponerMovimiento(db, datos));
  return conApi(db, async (base) => {
    const post = (ruta: string) => fetch(`${base}/api/ia/propuestas/${ruta}`, { method: 'POST' });
    assert.deepEqual(await (await post(`${alta}/confirmar`)).json(), { estado: 'confirmada', resultado: 1 });
    assert.match((await (await post(`${alta}/confirmar`)).json()).error, /ya está confirmada/);
    assert.match((await (await post(`${ajena}/confirmar`)).json()).error, /No existe esa propuesta/); // es de otra PC
    assert.equal((db.prepare(`SELECT con_ia FROM auditoria WHERE tabla = 'movimiento'`).get() as any).con_ia, 1);

    // Una corrección propuesta y, antes de confirmarla, el movimiento cambia a mano: no se pisa.
    const edicion = guardar(1, proponerMovimiento(db, { ...datos, accion: 'edicion', id: 1, importe_centavos: -2000 }));
    db.exec(`UPDATE movimiento SET detalle = 'cambiado a mano' WHERE id = 1`);
    assert.deepEqual(await (await post(`${edicion}/confirmar`)).json(), { estado: 'fallida', resultado: 'Cambió desde la propuesta: pedila de nuevo.' });
    assert.equal((db.prepare('SELECT importe_ars FROM movimiento WHERE id = 1').get() as any).importe_ars, -1000);

    const otra = guardar(1, proponerMovimiento(db, datos));
    assert.deepEqual(await (await post(`${otra}/descartar`)).json(), { estado: 'descartada' });
    assert.equal((db.prepare('SELECT count(*) n FROM movimiento').get() as any).n, 1);
  });
});

test('confirmar un gasto personal, una clave y la cotización; un pago no se anula desde el asistente (plan 069)', async () => {
  const { proponerFicha, proponerGastoPersonal, proponerMes, proponerMovimiento } = await import('./ia/propuestas.ts');
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01');
  db.exec(`INSERT INTO configuracion(clave, valor) VALUES ('pc.nombre', 'PC Uno');
           INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
           INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);
           INSERT INTO conversacion_ia(pc, titulo, mensajes_json, creada_en, actualizada_en) VALUES ('PC Uno', 'x', '[]', 'x', 'x');
           INSERT INTO movimiento(periodo_id, fecha, tipo, importe_ars, creado_en) VALUES (1, '2026-05-10', 'liquidacion', -5000, 'x')`);
  assert.throws(() => proponerMovimiento(db, { accion: 'anulacion', id: 1 }), /se anulan en su pantalla/);
  const guardar = (p: ReturnType<typeof proponerMes>) => Number(db.prepare(`INSERT INTO propuesta_ia(conversacion_id, tipo, accion, datos_json, antes_json, creada_en)
    VALUES (1, ?, ?, ?, ?, 'x')`).run(p.tipo, p.accion, JSON.stringify({ args: p.args, titulo: p.titulo, campos: p.campos }), p.antes && JSON.stringify(p.antes)).lastInsertRowid);
  const ids = [
    guardar(proponerGastoPersonal(db, { accion: 'alta', id: null, fecha: '2026-05-04', codigo: 'LAU', descripcion: 'Nafta', importe_centavos: 1200000 })),
    guardar(proponerFicha(db, { accion: 'alta', depto: 'AAA', lista: 'claves', id: null, campos_json: JSON.stringify({ nombre: 'Wifi', clave: 'prueba' }) })),
    guardar(proponerMes(db, { accion: 'cotizacion', mes: '2026-05', cotizacion: 1550 })),
  ];
  return conApi(db, async (base) => {
    for (const id of ids) assert.equal((await (await fetch(`${base}/api/ia/propuestas/${id}/confirmar`, { method: 'POST' })).json()).estado, 'confirmada');
    const uno = (sql: string) => Object.values(db.prepare(sql).get()!)[0];
    assert.equal(uno(`SELECT importe FROM gasto_ajeno WHERE codigo = 'LAU'`), 1200000);
    assert.equal(uno(`SELECT nombre FROM depto_clave`), 'Wifi');
    assert.equal(uno(`SELECT usd_cotizacion FROM periodo WHERE mes = '2026-05'`), 1550);
    assert.deepEqual((db.prepare(`SELECT tabla, con_ia FROM auditoria ORDER BY id`).all() as any[]).map((a) => [a.tabla, a.con_ia]),
      [['gasto_ajeno', 1], ['depto_clave', 1], ['periodo', 1]]);
  });
});
