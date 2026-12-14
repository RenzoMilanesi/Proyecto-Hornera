import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { avisarDemorados, GRAPH, RECIBIDO, TOPE_MEDIA, type D1, type D1Sentencia, type Env } from './worker.ts';

// D1 falso sobre node:sqlite: la misma forma prepare().bind().run()/all()/first().
function d1(): { d1: D1; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const sentencia = (sql: string, valores: unknown[] = []): D1Sentencia => {
    const vs = valores.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v)) as never[];
    return {
      bind: (...v) => sentencia(sql, v),
      run: async () => db.prepare(sql).run(...vs),
      all: async <T,>() => ({ results: db.prepare(sql).all(...vs) as T[] }),
      first: async <T,>() => (db.prepare(sql).get(...vs) as T | undefined) ?? null,
    };
  };
  return { d1: { prepare: (sql) => sentencia(sql) }, db };
}

const SECRETO = 'secreto-de-prueba';
const entorno = (DB: D1): Env => ({ DB, TOKEN: 'tk', APP_SECRET: SECRETO, VERIFY_TOKEN: 'vt', PHONE_NUMBER_ID: '111', CLAVE_HORNERA: 'clave-hornera' });

// Graph falso: registra lo que se le pide y contesta según la URL.
let pedidos: { url: string; body?: unknown }[] = [];
let tamañoFoto = 3;
const fetchOriginal = globalThis.fetch;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  pedidos.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url === `${GRAPH}/media1`) return Response.json({ url: 'https://lookaside.example/foto1', mime_type: 'image/jpeg', file_size: tamañoFoto });
  if (url === 'https://lookaside.example/foto1') return new Response(new Uint8Array([1, 2, 3]));
  if (url === `${GRAPH}/111/messages`) return Response.json({ messages: [{ id: 'wamid.salida' }] });
  if (url === `${GRAPH}/111?fields=display_phone_number`) return Response.json({ display_phone_number: '+54 341 000-0000' });
  return Response.json({ error: { message: 'no' } }, { status: 400 });
}) as typeof fetch;
afterEach(() => { pedidos = []; tamañoFoto = 3; });
process.on('exit', () => { globalThis.fetch = fetchOriginal; });

const webhook = (mensajes: object[], firma?: string, numero = '111') => {
  const cuerpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: numero }, contacts: [{ wa_id: '5493410000001', profile: { name: 'Chico Uno' } }], messages: mensajes } }] }] });
  return new Request('https://w.example/webhook', { method: 'POST', body: cuerpo,
    headers: { 'x-hub-signature-256': firma ?? `sha256=${createHmac('sha256', SECRETO).update(cuerpo).digest('hex')}` } });
};
const texto = (id: string, body: string, ts = 1_765_000_000) => ({ from: '5493410000001', id, timestamp: String(ts), type: 'text', text: { body } });
const deHornera = (ruta: string, init: RequestInit = {}, clave = 'clave-hornera') =>
  new Request(`https://w.example${ruta}`, { ...init, headers: { authorization: `Bearer ${clave}` } });

test('verificación del webhook: con el verify token devuelve el challenge; si no, 403', async () => {
  const env = entorno(d1().d1);
  const ok = await worker.fetch(new Request('https://w.example/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123'), env);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '123');
  const mal = await worker.fetch(new Request('https://w.example/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=123'), env);
  assert.equal(mal.status, 403);
});

test('webhook: con firma mala no guarda nada; con la buena guarda una vez aunque Meta lo reintente', async () => {
  const { d1: base, db } = d1();
  const env = entorno(base);
  assert.equal((await worker.fetch(webhook([texto('w1', 'pagué 5000')], 'sha256=00'), env)).status, 401);
  assert.equal((await worker.fetch(webhook([texto('w1', 'pagué 5000')], 'sin-prefijo'), env)).status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mensaje').get()!.n, 0);
  assert.equal((await worker.fetch(webhook([texto('w1', 'pagué 5000')]), env)).status, 200);
  assert.equal((await worker.fetch(webhook([texto('w1', 'pagué 5000')]), env)).status, 200);
  assert.deepEqual({ ...db.prepare('SELECT wamid, de, nombre, tipo, texto, recibido FROM mensaje').get() },
    { wamid: 'w1', de: '5493410000001', nombre: 'Chico Uno', tipo: 'text', texto: 'pagué 5000', recibido: 1_765_000_000 });
});

test('webhook: la foto se baja al llegar; una de más de 1,9 MB queda con el error y no se baja', async () => {
  const { d1: base, db } = d1();
  const env = entorno(base);
  const foto = (id: string) => ({ from: '5493410000001', id, timestamp: '1765000000', type: 'image', image: { id: 'media1', caption: 'plomero PELL3' } });
  await worker.fetch(webhook([foto('w1')]), env);
  const f = db.prepare('SELECT texto, media, media_tipo, media_error FROM mensaje').get()!;
  assert.deepEqual([f.texto, [...(f.media as Uint8Array)], f.media_tipo, f.media_error], ['plomero PELL3', [1, 2, 3], 'image/jpeg', null]);
  assert.equal(pedidos[1].url, 'https://lookaside.example/foto1');

  tamañoFoto = TOPE_MEDIA + 1;
  pedidos = [];
  await worker.fetch(webhook([foto('w2')]), env);
  const g = db.prepare("SELECT media, media_error FROM mensaje WHERE wamid = 'w2'").get()!;
  assert.equal(g.media, null);
  assert.match(String(g.media_error), /1,9 MB/);
  assert.equal(pedidos.length, 1); // solo la consulta del tamaño
});

test('webhook: un mensaje a otro número de la misma cuenta de Meta (p. ej. el de Stays) no se guarda (plan 089)', async () => {
  const { d1: base, db } = d1();
  const r = await worker.fetch(webhook([texto('w1', 'hola, a qué hora es el check-in?'), { from: '5493410000001', id: 'w2', timestamp: '1765000000', type: 'image', image: { id: 'media1' } }], undefined, '222'), entorno(base));
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mensaje').get()!.n, 0);
  assert.equal(pedidos.length, 0); // ni siquiera baja la foto
});

test('webhook: los avisos de entregado/leído no guardan nada', async () => {
  const { d1: base, db } = d1();
  const cuerpo = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.salida', status: 'read' }] } }] }] });
  const r = await worker.fetch(new Request('https://w.example/webhook', { method: 'POST', body: cuerpo,
    headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRETO).update(cuerpo).digest('hex')}` } }), entorno(base));
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mensaje').get()!.n, 0);
});

test('rutas de Hornera: sin clave o con otra, 401', async () => {
  const env = entorno(d1().d1);
  assert.equal((await worker.fetch(new Request('https://w.example/pendientes'), env)).status, 401);
  assert.equal((await worker.fetch(deHornera('/pendientes', {}, 'otra'), env)).status, 401);
  assert.equal((await worker.fetch(deHornera('/hecho', { method: 'POST', body: '{}' }, ''), env)).status, 401);
});

test('pendientes en orden y sin la foto; media la da aparte; hecho los borra', async () => {
  const { d1: base } = d1();
  const env = entorno(base);
  await worker.fetch(webhook([texto('w2', 'segundo', 1_765_000_100), texto('w1', 'primero', 1_765_000_000),
    { from: '5493410000001', id: 'w3', timestamp: '1765000200', type: 'image', image: { id: 'media1' } }]), env);
  const lista = await (await worker.fetch(deHornera('/pendientes'), env)).json() as { wamid: string; tiene_media: boolean; media?: unknown }[];
  assert.deepEqual(lista.map((m) => [m.wamid, m.tiene_media]), [['w1', false], ['w2', false], ['w3', true]]);
  assert.ok(lista.every((m) => !('media' in m)));
  const media = await worker.fetch(deHornera('/media/w3'), env);
  assert.equal(media.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await media.arrayBuffer())], [1, 2, 3]);
  assert.equal((await worker.fetch(deHornera('/media/w1'), env)).status, 404);
  await worker.fetch(deHornera('/hecho', { method: 'POST', body: JSON.stringify({ wamids: ['w1', 'w3'] }) }), env);
  const quedan = await (await worker.fetch(deHornera('/pendientes'), env)).json() as { wamid: string }[];
  assert.deepEqual(quedan.map((m) => m.wamid), ['w2']);
});

test('responder: manda por Graph como respuesta al mensaje; el error de Meta vuelve tal cual', async () => {
  const env = entorno(d1().d1);
  const ok = await worker.fetch(deHornera('/responder', { method: 'POST', body: JSON.stringify({ a: '5493410000001', texto: 'Anotado', responde_a: 'w1' }) }), env);
  assert.equal(ok.status, 200);
  assert.deepEqual(pedidos[0], { url: `${GRAPH}/111/messages`, body: {
    messaging_product: 'whatsapp', to: '5493410000001', type: 'text', text: { body: 'Anotado' }, context: { message_id: 'w1' } } });
  const mal = await worker.fetch(deHornera('/responder', { method: 'POST', body: JSON.stringify({ a: '1', texto: 'x' }) }), { ...env, PHONE_NUMBER_ID: '999' });
  assert.equal(mal.status, 502);
  assert.equal((await mal.json() as { error: string }).error, 'no');
  assert.equal((await worker.fetch(deHornera('/responder', { method: 'POST', body: '{}' }), env)).status, 400);
});

test('estado: pendientes, el más viejo y el número; un token rechazado da 502', async () => {
  const env = entorno(d1().d1);
  await worker.fetch(webhook([texto('w1', 'x', 1_765_000_000)]), env);
  assert.deepEqual(await (await worker.fetch(deHornera('/estado'), env)).json(), { pendientes: 1, mas_viejo: 1_765_000_000, numero: '+54 341 000-0000' });
  assert.equal((await worker.fetch(deHornera('/estado'), { ...env, PHONE_NUMBER_ID: '999' })).status, 502);
});

test('cron: avisa "Recibido" una sola vez a los que esperan más de 10 minutos', async () => {
  const { d1: base, db } = d1();
  const env = entorno(base);
  const ahora = 1_765_001_000_000;
  await worker.fetch(webhook([texto('viejo', 'x', ahora / 1000 - 601), texto('nuevo', 'y', ahora / 1000 - 60)]), env);
  pedidos = [];
  await avisarDemorados(env, ahora);
  await avisarDemorados(env, ahora);
  assert.equal(pedidos.length, 1);
  assert.deepEqual(pedidos[0].body, { messaging_product: 'whatsapp', to: '5493410000001', type: 'text', text: { body: RECIBIDO }, context: { message_id: 'viejo' } });
  assert.deepEqual(db.prepare('SELECT wamid, avisado FROM mensaje ORDER BY wamid').all().map((r) => [r.wamid, r.avisado]), [['nuevo', 0], ['viejo', 1]]);
});
