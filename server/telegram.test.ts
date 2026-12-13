// Correr: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type * as ia from 'asistente-ia';
import { abrirDb } from './db.ts';
import { arrancarBot, clienteTelegram, ErrorTelegram, procesarUpdate, reintentar, type DepsBot, type Telegram, type Update } from './telegram.ts';
import { adjuntoDe } from './adjuntos.ts';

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

function telegramFalso() {
  const enviados: { chat: number; texto: string }[] = [];
  const cola: (Update[] | Error)[] = [];
  const tg: Telegram = {
    traer: async (_offset, senal) => {
      const x = cola.shift();
      if (x instanceof Error) throw x;
      if (x) return x;
      await new Promise((_, no) => senal?.addEventListener('abort', () => no(new Error('cortado')))); // espera larga
      return [];
    },
    enviar: async (chat, texto) => { enviados.push({ chat, texto }); },
    foto: async () => JPG,
    yo: async () => '@bot_prueba',
  };
  return { tg, enviados, cola };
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
let siguiente = 1;
const mensaje = (texto: string, extra: Partial<NonNullable<Update['message']>> = {}, de = 42): Update => {
  const n = siguiente++;
  return { update_id: n, message: { message_id: 100 + n, chat: { id: de }, from: { id: de, first_name: 'Contacto', last_name: 'Prueba' }, text: texto, ...extra } };
};
const autorizar = (db: ReturnType<typeof base>, id = 42) =>
  db.prepare(`INSERT INTO contacto_telegram(id, nombre, estado, creado_en) VALUES (?, 'Contacto Prueba', 'autorizado', 'x')`).run(id);
const gasto = (codigo: string, monto: number, fecha = '2026-12-13', descripcion = 'plomero') => ({ fecha, codigo, descripcion, monto });
const movimientos = (db: ReturnType<typeof base>) =>
  db.prepare(`SELECT importe_ars, detalle, origen FROM movimiento ORDER BY id`).all().map((m) => ({ ...m }));
const ultimo = (db: ReturnType<typeof base>) =>
  ({ ...db.prepare('SELECT estado, texto, respuesta, error FROM mensaje_telegram ORDER BY id DESC LIMIT 1').get() });

function deps(cliente: ia.ClienteIa | null) {
  const t = telegramFalso();
  const d: DepsBot = { tg: t.tg, ia: () => cliente, ahora: () => AHORA };
  return { ...t, deps: d };
}

test('un desconocido queda pendiente, no carga nada y la IA no se llama', async () => {
  const db = base();
  const { cliente, pedidos } = iaFalsa([]);
  const { deps: d, enviados } = deps(cliente);
  await procesarUpdate(db, mensaje('pagué 12000 plomero AAA'), d);
  assert.deepEqual({ ...db.prepare('SELECT nombre, estado FROM contacto_telegram').get() }, { nombre: 'Contacto Prueba', estado: 'pendiente' });
  assert.equal(movimientos(db).length, 0);
  assert.equal(pedidos.length, 0);
  assert.equal(ultimo(db).estado, 'ignorado');
  assert.match(enviados[0].texto, /no estás habilitado/);

  db.prepare(`UPDATE contacto_telegram SET estado = 'bloqueado'`).run();
  await procesarUpdate(db, mensaje('pagué 12000 plomero AAA'), d);
  assert.equal(enviados.length, 1); // a un bloqueado no se le contesta
});

test('autorizado: el gasto entra en el mes abierto, con su origen, y el bot contesta "Anotado"', async () => {
  const db = base();
  autorizar(db);
  const { cliente, pedidos } = iaFalsa([{ gastos: [gasto('aaa ', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  const u = mensaje('pagué 12000 al plomero en aaa');
  await procesarUpdate(db, u, d);
  assert.deepEqual(movimientos(db), [{ importe_ars: -1_200_000, detalle: 'plomero', origen: `telegram:42:${u.message!.message_id}:1` }]);
  assert.equal(enviados[0].texto, 'Anotado: $ 12.000,00 · AAA · plomero (diciembre)');
  assert.equal(ultimo(db).estado, 'cargado');
  // El modelo ve la fecha de hoy y los deptos activos.
  const texto = JSON.stringify(pedidos[0].messages);
  assert.match(texto, /Hoy: 2026-12-13/);
  assert.match(texto, /AAA \(Depto A\)/);

  await procesarUpdate(db, u, d); // el mismo update otra vez (reinicio): no se procesa
  assert.equal(movimientos(db).length, 1);
  assert.equal(enviados.length, 1);
});

test('código ajeno va a Gastos personales; varios gastos en un mensaje, uno por renglón', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 5000, '2026-12-12', 'expensas'), gasto('CASA', 3000, '2026-12-12', 'gas')], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await procesarUpdate(db, mensaje('expensas AAA 5000 y gas de casa 3000'), d);
  assert.equal(movimientos(db).length, 1);
  assert.deepEqual({ ...db.prepare('SELECT codigo, importe FROM gasto_ajeno').get() }, { codigo: 'CASA', importe: 300_000 });
  assert.equal(enviados[0].texto, 'Anotado: $ 5.000,00 · AAA · expensas (diciembre)\nAnotado en gastos personales: $ 3.000,00 · CASA · gas');
});

test('si falta un dato el bot pregunta y la respuesta se lee junto con el mensaje anterior', async () => {
  const db = base();
  autorizar(db);
  const { cliente, pedidos } = iaFalsa([{ gastos: [], pregunta: '¿De qué depto es?' }, { gastos: [gasto('AAA', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await procesarUpdate(db, mensaje('pagué 12000 al plomero', { photo: [{ file_id: 'chica', width: 90 }, { file_id: 'grande', width: 1280 }] }), d);
  assert.equal(enviados[0].texto, '¿De qué depto es?');
  assert.equal(ultimo(db).estado, 'pregunta');
  assert.equal(movimientos(db).length, 0);

  await procesarUpdate(db, mensaje('AAA'), d);
  assert.match(JSON.stringify(pedidos[1].messages), /pagué 12000 al plomero\\nAAA/);
  assert.match(JSON.stringify(pedidos[1].messages), /"type":"image"/); // la foto del primer mensaje sigue
  assert.equal(movimientos(db).length, 1);
  const [mov] = db.prepare('SELECT id FROM movimiento').all() as { id: number }[];
  assert.notEqual(adjuntoDe(db, mov.id), null); // la foto queda como comprobante del gasto
  assert.deepEqual(db.prepare('SELECT estado FROM mensaje_telegram ORDER BY id').all().map((m) => m.estado), ['ignorado', 'cargado']);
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
  for (const t of ['uno', 'dos', 'tres', 'cuatro']) await procesarUpdate(db, mensaje(t), d);
  assert.equal(movimientos(db).length, 0);
  assert.equal(enviados.length, 4);
  enviados.forEach((e) => assert.match(e.texto, /me lo mandás de nuevo/i));
});

test('un gasto de un mes cerrado no se carga y se avisa', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 5000, '2026-11-20')], pregunta: null }]);
  const { deps: d, enviados } = deps(cliente);
  await procesarUpdate(db, mensaje('el 20/11 pagué 5000 en AAA'), d);
  assert.equal(movimientos(db).length, 0);
  assert.equal(ultimo(db).estado, 'rechazado');
  assert.match(enviados[0].texto, /mes ya cerrado/);
});

test('sin IA o con la IA caída queda en error; reintentar lo carga y le contesta al chico', async () => {
  const db = base();
  autorizar(db);
  const sinIa = deps(null);
  await procesarUpdate(db, mensaje('pagué 12000 plomero AAA'), sinIa.deps);
  assert.equal(ultimo(db).estado, 'error');
  assert.match(ultimo(db).error as string, /API key/);
  assert.match(sinIa.enviados[0].texto, /falta configurar la IA/);

  const caida = iaFalsa([new Error('sin conexión'), { gastos: [gasto('AAA', 12000)], pregunta: null }]);
  const { deps: d, enviados } = deps(caida.cliente);
  await procesarUpdate(db, mensaje('pagué 8000 vidrios AAA'), d);
  assert.equal(ultimo(db).estado, 'error');
  assert.match(enviados[0].texto, /la oficina lo va a revisar/);

  const { id } = db.prepare(`SELECT id FROM mensaje_telegram ORDER BY id DESC LIMIT 1`).get() as { id: number };
  assert.deepEqual(await reintentar(db, id, d), { estado: 'cargado', error: null });
  assert.equal(movimientos(db).length, 1);
  assert.match(enviados[1].texto, /^Anotado/);
  await assert.rejects(reintentar(db, id, d), /Solo se reintentan/);
});

test('el bucle procesa en orden, guarda el offset después de cada uno y para con un token malo', async () => {
  const db = base();
  autorizar(db);
  const { cliente } = iaFalsa([{ gastos: [gasto('AAA', 1000)], pregunta: null }, { gastos: [gasto('AAA', 2000)], pregunta: null }]);
  const t = deps(cliente);
  const a = mensaje('uno'), b = mensaje('dos');
  t.cola.push(new Error('sin internet'), [a, b], new ErrorTelegram(401, 'token malo'));
  const bot = arrancarBot(db, t.deps, 1);
  for (let i = 0; i < 100 && bot.estado().estado === 'andando'; i++) await new Promise((ok) => setTimeout(ok, 5));
  assert.deepEqual(bot.estado(), { estado: 'error', error: 'token malo' });
  assert.equal(movimientos(db).length, 2);
  assert.equal((db.prepare(`SELECT valor FROM configuracion WHERE clave = 'telegram.offset'`).get() as { valor: string }).valor, String(b.update_id + 1));
  await bot.detener();
});

test('detener corta la espera larga de Telegram', async () => {
  const db = base();
  const t = deps(null);
  const bot = arrancarBot(db, t.deps);
  await bot.detener();
  assert.equal(bot.estado().estado, 'detenido');
});

test('cliente de Telegram: pide con offset y espera larga, baja la foto y traduce 401 y 409', async () => {
  const pedidos: { url: string; cuerpo: unknown }[] = [];
  const respuestas: Record<string, object> = {
    getUpdates: { ok: true, result: [] },
    getFile: { ok: true, result: { file_path: 'photos/f.jpg' } },
    getMe: { ok: false, error_code: 401, description: 'Unauthorized' },
    sendMessage: { ok: false, error_code: 409, description: 'Conflict' },
  };
  const f = (async (url: string, init?: RequestInit) => {
    pedidos.push({ url, cuerpo: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.includes('/file/')) return new Response(JPG);
    return Response.json(respuestas[url.split('/').pop()!]);
  }) as typeof fetch;
  const tg = clienteTelegram('123:abc', f);
  assert.deepEqual(await tg.traer(7), []);
  assert.deepEqual(pedidos[0], { url: 'https://api.telegram.org/bot123:abc/getUpdates', cuerpo: { offset: 7, timeout: 30, allowed_updates: ['message'] } });
  assert.deepEqual(await tg.foto('x'), JPG);
  assert.equal(pedidos[2].url, 'https://api.telegram.org/file/bot123:abc/photos/f.jpg');
  await assert.rejects(tg.yo(), (e) => e instanceof ErrorTelegram && e.codigo === 401 && /token/.test(e.message));
  await assert.rejects(tg.enviar(1, 'hola'), (e) => e instanceof ErrorTelegram && e.codigo === 409 && /otra PC/.test(e.message));
});
