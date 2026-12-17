// Correr: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as ia from 'asistente-ia';
import { abrirDb } from './db.ts';
import { arrancarBot, clienteWorker, contestar, ErrorWorker, procesarMensaje, reintentar, type DepsBot, type MensajeWorker, type Worker } from './whatsapp.ts';
import { adjuntosDe } from './adjuntos.ts';

function base() {
  const db = abrirDb(':memory:');
  db.exec(`
    INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, usd_cotizacion, costo_hora_limpieza,
      servicio_limpieza, servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento, tarifa_base, adicional_huesped,
      cargo_tramo_1, cargo_tramo_2, cm_fee_usd, estado) VALUES
      ('2026-11', '2026-11-01', '2026-12-01', '2026-11-28', '2026-12-10', 1000, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 'cerrado'),
      ('2026-12', '2026-12-01', '2027-01-01', '2026-12-28', '2027-01-10', 1000, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 'abierto');
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1);`);
  return db;
}

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const NUMERO = '5493410000042';

// Worker falso en memoria: la cola de pendientes, lo que se contestó y lo que se marcó hecho.
function workerFalso() {
  const enviados: { a: string; texto: string; respondeA?: string }[] = [];
  const cola: MensajeWorker[] = [];
  const hechos: string[] = [];
  const fallas: { pendientes?: Error[]; responder?: Error[] } = {};
  const worker: Worker = {
    pendientes: async () => { const f = fallas.pendientes?.shift(); if (f) throw f; return cola.slice(0, 20); },
    media: async () => JPG,
    responder: async (a, texto, respondeA) => { const f = fallas.responder?.shift(); if (f) throw f; enviados.push({ a, texto, respondeA }); },
    hecho: async (wamids) => { hechos.push(...wamids); wamids.forEach((w) => cola.splice(cola.findIndex((m) => m.wamid === w), 1)); },
    estado: async () => ({ pendientes: cola.length, mas_viejo: cola[0]?.recibido ?? null, numero: '+54 341 000-0000' }),
  };
  return { worker, enviados, cola, hechos, fallas };
}

// La IA falsa contesta lo que le toca a cada llamada; un Error la hace fallar. Guarda lo que recibió.
function iaFalsa(respuestas: (object | Error)[]) {
  const pedidos: ia.Pedido[] = [];
  const cliente: ia.ClienteIa = {
    create: async (p) => {
      pedidos.push(p);
      const r = respuestas.shift();
      if (!r) throw new Error('la IA falsa no tiene más respuestas');
      if (r instanceof Error) throw r;
      return { content: [{ type: 'text', text: JSON.stringify(r) }], stop_reason: 'end_turn',
        usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as ia.RespuestaApi;
    },
  };
  return { cliente, pedidos };
}

const AHORA = new Date('2026-12-13T12:00:00-03:00');
const segundos = (d: string) => Math.floor(new Date(d).getTime() / 1000);
let siguiente = 1;
const mensaje = (texto: string | null, extra: Partial<MensajeWorker> = {}, de = NUMERO): MensajeWorker => ({
  wamid: `wamid.${siguiente++}`, de, nombre: 'Contacto Prueba', tipo: 'text', texto, media_error: null,
  recibido: segundos('2026-12-13T11:59:00-03:00'), tiene_media: false, ...extra,
});
const autorizar = (db: ReturnType<typeof base>, numero = NUMERO) =>
  db.prepare(`INSERT INTO contacto_whatsapp(numero, nombre, estado, creado_en) VALUES (?, 'Contacto Prueba', 'autorizado', 'x')`).run(numero);
const gasto = (codigo: string, monto: number, fecha = '2026-12-13', descripcion = 'plomero') => ({ fecha, codigo, descripcion, monto });
const movimientos = (db: ReturnType<typeof base>) =>
  db.prepare(`SELECT importe_ars, detalle, origen FROM movimiento ORDER BY id`).all().map((m) => ({ ...m }));
const ultimo = (db: ReturnType<typeof base>) =>
  ({ ...db.prepare('SELECT estado, texto, respuesta, error, respondido FROM mensaje_whatsapp ORDER BY id DESC LIMIT 1').get() });

function deps(cliente: ia.ClienteIa | null) {
  const w = workerFalso();
  const d: DepsBot = { worker: w.worker, ia: () => cliente, ahora: () => AHORA };
  return { ...w, deps: d };
}
// Como el bucle: procesar y contestar.
const atenderUno = async (db: ReturnType<typeof base>, m: MensajeWorker, d: DepsBot) => { await procesarMensaje(db, m, d); await contestar(db, m.wamid, d); };

test('un desconocido queda pendiente, no carga nada y la IA no se llama', async () => {
  const db = base();
  const { cliente, pedidos } = iaFalsa([]);
  const { deps: d, enviados } = deps(cliente);
  await atenderUno(db, mensaje('pagué 12000 plomero AAA'), d);
  assert.deepEqual({ ...db.prepare('SELECT numero, nombre, estado FROM contacto_whatsapp').get() }, { numero: NUMERO, nombre: 'Contacto Prueba', estado: 'pendiente' });
  assert.equal(movimientos(db).length, 0);
  assert.equal(pedidos.length, 0);
  assert.equal(ultimo(db).estado, 'ignorado');
  assert.match(enviados[0].texto, /no estás habilitado/);
  assert.equal(enviados[0].a, NUMERO);

  db.prepare(`UPDATE contacto_whatsapp SET estado = 'bloqueado'`).run();
  await atenderUno(db, mensaje('pagué 12000 plomero AAA'), d);
  assert.equal(enviados.length, 1); // a un bloqueado no se le contesta
});

test('autorizado: el gasto entra en el mes abierto, con su origen, y el bot contesta "Anotado" una sola vez', async () => {
  const db = base();
  autorizar(db);
  const { cliente, pedidos } = iaFalsa([{ gastos: [gasto('aaa ', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  const m = mensaje('pagué 12000 al plomero en aaa');
  await atenderUno(db, m, d);
  assert.deepEqual(movimientos(db), [{ importe_ars: -1_200_000, detalle: 'plomero', origen: `whatsapp:${m.wamid}:1` }]);
  assert.deepEqual(enviados, [{ a: NUMERO, texto: 'Anotado: $ 12.000,00 · AAA · plomero (diciembre)', respondeA: m.wamid }]);
  assert.equal(ultimo(db).estado, 'cargado');
  assert.equal(ultimo(db).respondido, 1);
  const texto = JSON.stringify(pedidos[0].messages);
  assert.match(texto, /Mensaje mandado el: 2026-12-13/);
  assert.match(texto, /AAA \(Depto A\)/);

  await atenderUno(db, m, d); // el mismo mensaje otra vez (el Worker lo devolvió): no se procesa ni se contesta
  assert.equal(movimientos(db).length, 1);
  assert.equal(enviados.length, 1);
});

test('código ajeno va a Gastos personales; varios gastos en un mensaje, uno por renglón', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 5000, '2026-12-12', 'expensas'), gasto('CASA', 3000, '2026-12-12', 'gas')], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await atenderUno(db, mensaje('expensas AAA 5000 y gas de casa 3000'), d);
  assert.equal(movimientos(db).length, 1);
  assert.deepEqual({ ...db.prepare('SELECT codigo, importe FROM gasto_ajeno').get() }, { codigo: 'CASA', importe: 300_000 });
  assert.equal(enviados[0].texto, 'Anotado: $ 5.000,00 · AAA · expensas (diciembre)\nAnotado en gastos personales: $ 3.000,00 · CASA · gas');
});

test('si falta un dato el bot pregunta y la respuesta se lee junto con el mensaje anterior, con su foto', async () => {
  const db = base();
  autorizar(db);
  const { cliente, pedidos } = iaFalsa([{ gastos: [], pregunta: '¿De qué depto es?' }, { gastos: [gasto('AAA', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await atenderUno(db, mensaje('pagué 12000 al plomero', { tipo: 'image', tiene_media: true }), d);
  assert.equal(enviados[0].texto, '¿De qué depto es?');
  assert.equal(ultimo(db).estado, 'pregunta');
  assert.equal(movimientos(db).length, 0);

  await atenderUno(db, mensaje('AAA', { recibido: segundos('2026-12-13T12:10:00-03:00') }), d);
  assert.match(JSON.stringify(pedidos[1].messages), /pagué 12000 al plomero\\nAAA/);
  assert.match(JSON.stringify(pedidos[1].messages), /"type":"image"/); // la foto del primer mensaje sigue
  const [mov] = db.prepare('SELECT id FROM movimiento').all() as { id: number }[];
  assert.equal(adjuntosDe(db, mov.id).length, 1); // la foto queda como comprobante del gasto
  assert.deepEqual(db.prepare('SELECT estado FROM mensaje_whatsapp ORDER BY id').all().map((m) => m.estado), ['ignorado', 'cargado']);
});

test('lo que la IA inventa no entra: monto negativo, código que no existe o fecha rara pasan a pregunta', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([
    { gastos: [gasto('AAA', -5)], pregunta: null },
    { gastos: [gasto('ZZZ', 5000)], pregunta: null },
    { gastos: [gasto('AAA', 5000, '13/12/2026')], pregunta: null },
    { gastos: [], pregunta: null },
  ]);
  const { deps: d, enviados } = deps(cliente);
  // Separados por más de 30 min: cada uno se lee solo.
  for (const [i, t] of ['uno', 'dos', 'tres', 'cuatro'].entries()) await atenderUno(db, mensaje(t, { recibido: segundos('2026-12-13T08:00:00-03:00') + i * 3600 }), d);
  assert.equal(movimientos(db).length, 0);
  assert.equal(enviados.length, 4);
  enviados.forEach((e) => assert.match(e.texto, /me lo mandás de nuevo/i));
});

test('la fecha es la del envío: un mensaje del 30/11 leído en diciembre va a noviembre, y con noviembre cerrado se rechaza', async () => {
  const db = base();
  autorizar(db);
  const { cliente, pedidos } = iaFalsa([{ gastos: [gasto('AAA', 5000, '2026-11-30')], pregunta: null }, { gastos: [gasto('AAA', 5000, '2026-11-30')], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  const viejo = { recibido: segundos('2026-11-30T21:30:00-03:00') }; // 00:30 del 1/12 en UTC
  await atenderUno(db, mensaje('pagué 5000 en AAA', viejo), d);
  assert.match(JSON.stringify(pedidos[0].messages), /Mensaje mandado el: 2026-11-30/);
  assert.equal(ultimo(db).estado, 'rechazado'); // noviembre está cerrado
  assert.match(enviados[0].texto, /mes ya cerrado/);

  db.prepare(`UPDATE periodo SET estado = 'abierto' WHERE mes = '2026-11'`).run();
  await atenderUno(db, mensaje('pagué 5000 en AAA', viejo), d);
  assert.equal(ultimo(db).estado, 'cargado');
  assert.match(enviados[1].texto, /\(noviembre\)/);
});

test('sin IA o con la IA caída queda en error; reintentar lo carga y le contesta al chico', async () => {
  const db = base();
  autorizar(db);
  const sinIa = deps(null);
  await atenderUno(db, mensaje('pagué 12000 plomero AAA'), sinIa.deps);
  assert.equal(ultimo(db).estado, 'error');
  assert.match(ultimo(db).error as string, /API key/);
  assert.match(sinIa.enviados[0].texto, /falta configurar la IA/);

  const caida = iaFalsa([new Error('sin conexión'), { gastos: [gasto('AAA', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(caida.cliente);
  await atenderUno(db, mensaje('pagué 8000 vidrios AAA', { recibido: segundos('2026-12-13T08:00:00-03:00') }), d);
  assert.equal(ultimo(db).estado, 'error');
  assert.match(enviados[0].texto, /la oficina lo va a revisar/);

  const { id } = db.prepare(`SELECT id FROM mensaje_whatsapp ORDER BY id DESC LIMIT 1`).get() as { id: number };
  assert.deepEqual(await reintentar(db, id, d), { estado: 'cargado', error: null });
  assert.equal(movimientos(db).length, 1);
  assert.match(enviados[1].texto, /^Anotado/);
  assert.equal(ultimo(db).respondido, 1);
  await assert.rejects(reintentar(db, id, d), /Solo se reintentan/);
});

test('audio o documento: se registra como ignorado y se le explica; la foto que no llegó se avisa', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 900)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await atenderUno(db, mensaje(null, { tipo: 'audio' }), d);
  assert.equal(ultimo(db).estado, 'ignorado');
  assert.match(enviados[0].texto, /solo leo texto y fotos/);

  await atenderUno(db, mensaje('900 AAA', { tipo: 'image', media_error: 'La foto pesa más de 1,9 MB.', recibido: segundos('2026-12-13T08:00:00-03:00') }), d);
  assert.match(enviados[1].texto, /^Anotado[\s\S]*La foto no llegó: La foto pesa más de 1,9 MB\./);
});

test('corte después de procesar y antes de contestar: al volver contesta una vez y no carga de nuevo', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }]);
  const { deps: d, enviados, cola, hechos, fallas } = deps(cliente);
  const m = mensaje('uno');
  cola.push(m);
  fallas.responder = [new ErrorWorker(0, 'sin internet')];
  const bot = arrancarBot(db, d, 1);
  for (let i = 0; i < 200 && !hechos.length; i++) await new Promise((ok) => setTimeout(ok, 5));
  await bot.detener();
  assert.equal(movimientos(db).length, 1);
  assert.equal(enviados.length, 1);
  assert.deepEqual(hechos, [m.wamid]);
  assert.equal(ultimo(db).respondido, 1);
});

test('corte después de contestar y antes de marcar hecho: no contesta de nuevo', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  const m = mensaje('uno');
  await atenderUno(db, m, d);
  await atenderUno(db, m, d); // el Worker lo devuelve porque "hecho" no llegó
  assert.equal(enviados.length, 1);
  assert.equal(movimientos(db).length, 1);
});

test('Meta rechaza la respuesta: no traba la cola; sin conexión con el Worker, sí se reintenta', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }]);
  const { deps: d, fallas } = deps(cliente);
  const m = mensaje('uno');
  await procesarMensaje(db, m, d);
  fallas.responder = [new ErrorWorker(0, 'sin internet')];
  await assert.rejects(contestar(db, m.wamid, d), /sin internet/);
  assert.equal(ultimo(db).respondido, 0);
  fallas.responder = [new ErrorWorker(502, 'Recipient phone number not in allowed list')];
  await contestar(db, m.wamid, d);
  assert.equal(ultimo(db).respondido, 1);
});

test('el bucle procesa en orden, saca del Worker lo hecho y para con una clave mala', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }, { gastos: [gasto('AAA', 2000)], pregunta: null }]);
  const t = deps(cliente);
  const a = mensaje('uno', { recibido: segundos('2026-12-13T08:00:00-03:00') }), b = mensaje('dos');
  t.cola.push(a, b);
  t.fallas.pendientes = [new Error('sin internet')];
  const bot = arrancarBot(db, t.deps, 1);
  for (let i = 0; i < 200 && t.hechos.length < 2; i++) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual(t.hechos, [a.wamid, b.wamid]);
  assert.deepEqual(movimientos(db).map((m) => m.importe_ars), [-100_000, -200_000]);
  t.fallas.pendientes = [new ErrorWorker(401, 'La clave del Worker no es válida.')];
  for (let i = 0; i < 200 && bot.estado().estado === 'andando'; i++) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual(bot.estado(), { estado: 'error', error: 'La clave del Worker no es válida.' });
  await bot.detener();
});

test('un error inesperado al procesar no traba la cola: queda en error, sale del Worker y se puede reintentar', async () => {
  const db = base();
  autorizar(db);
  const t = deps(null);
  let rota = true;
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }]);
  t.deps.ia = () => { if (rota) throw new Error('algo inesperado'); return cliente; };
  const m = mensaje('uno');
  t.cola.push(m);
  const bot = arrancarBot(db, t.deps, 1);
  for (let i = 0; i < 200 && !t.hechos.length; i++) await new Promise((ok) => setTimeout(ok, 5));
  await bot.detener();
  assert.deepEqual(t.hechos, [m.wamid]);
  assert.deepEqual([ultimo(db).estado, ultimo(db).error], ['error', 'algo inesperado']);
  rota = false;
  const { id } = db.prepare('SELECT id FROM mensaje_whatsapp').get() as { id: number };
  assert.deepEqual(await reintentar(db, id, t.deps), { estado: 'cargado', error: null });
  assert.match(t.enviados[0].texto, /^Anotado/);
});

test('detener corta la espera, aunque llegue mientras se piden los pendientes', async () => {
  const db = base();
  const t = deps(null);
  const bot = arrancarBot(db, t.deps); // espera de 10 s entre lecturas
  const desde = Date.now();
  await bot.detener();
  assert.ok(Date.now() - desde < 1000);
  assert.equal(bot.estado().estado, 'detenido');
});

test('cliente del Worker: clave en cada pedido, rutas y errores traducidos', async () => {
  const pedidos: { url: string; auth: string | null; cuerpo: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    pedidos.push({ url, auth: new Headers(init?.headers).get('authorization'), cuerpo: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith('/pendientes')) return Response.json([]);
    if (url.includes('/media/')) return new Response(JPG);
    if (url.endsWith('/responder')) return Response.json({ error: 'Recipient not allowed' }, { status: 502 });
    if (url.endsWith('/estado')) return Response.json({ error: 'x' }, { status: 401 });
    return Response.json({ ok: true });
  }) as typeof fetch;
  const w = clienteWorker({ url: 'https://w.example/', clave: 'k' }, f);
  assert.deepEqual(await w.pendientes(), []);
  assert.deepEqual(pedidos[0], { url: 'https://w.example/pendientes', auth: 'Bearer k', cuerpo: null });
  assert.deepEqual(await w.media('wamid.A=='), JPG);
  assert.equal(pedidos[1].url, 'https://w.example/media/wamid.A%3D%3D');
  await assert.rejects(w.responder('549', 'hola', 'w1'), (e) => e instanceof ErrorWorker && e.codigo === 502 && /Recipient/.test(e.message));
  assert.deepEqual(pedidos[2].cuerpo, { a: '549', texto: 'hola', responde_a: 'w1' });
  await assert.rejects(w.estado(), (e) => e instanceof ErrorWorker && e.codigo === 401 && /clave/.test(e.message));
  await w.hecho(['w1']);
  assert.deepEqual(pedidos.at(-1)!.cuerpo, { wamids: ['w1'] });
  const caido = clienteWorker({ url: 'https://w.example', clave: 'k' }, (async () => { throw new TypeError('fetch failed'); }) as typeof fetch);
  await assert.rejects(caido.pendientes(), (e) => e instanceof ErrorWorker && e.codigo === 0 && /internet/.test(e.message));
});
