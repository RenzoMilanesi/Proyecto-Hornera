// Intermediario del bot de gastos por WhatsApp (plan 088). Corre en Cloudflare Workers, no en Electron:
// Meta solo empuja los mensajes a una URL pública (webhook), y la PC servidor no la tiene. El Worker los guarda en D1
// hasta que Hornera los lee, descarga la foto al llegar (la URL de Meta vence) y manda las respuestas. Los secretos de
// Meta viven solo acá; Hornera entra con CLAVE_HORNERA.

// Lo poco de D1 que se usa (sin @cloudflare/workers-types: una dependencia para tres métodos no vale).
export interface D1Sentencia {
  bind(...valores: unknown[]): D1Sentencia;
  run(): Promise<unknown>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
export interface D1 { prepare(sql: string): D1Sentencia }

export interface Env {
  DB: D1;
  TOKEN: string;            // token permanente del usuario del sistema de Meta
  APP_SECRET: string;       // firma de los webhooks
  VERIFY_TOKEN: string;     // lo que Meta manda al verificar el webhook
  PHONE_NUMBER_ID: string;
  CLAVE_HORNERA: string;    // la que se carga en Hornera
}

// ponytail: versión fija de la Graph API; Meta mantiene cada una unos dos años. Subirla acá y volver a desplegar.
export const GRAPH = 'https://graph.facebook.com/v23.0';
export const TOPE_MEDIA = 1_900_000; // D1 guarda hasta 2 MB por fila
export const AVISO_MS = 10 * 60_000;
export const RECIBIDO = 'Recibido. Lo anoto cuando la oficina se conecte.';

const json = (dato: unknown, status = 200) =>
  new Response(JSON.stringify(dato), { status, headers: { 'content-type': 'application/json' } });
const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (s: string) => {
  if (!/^([0-9a-f]{2})+$/i.test(s)) return null;
  return Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
};

async function firmaValida(cuerpo: ArrayBuffer, cabecera: string | null, secreto: string) {
  const firma = cabecera?.startsWith('sha256=') ? hex(cabecera.slice(7)) : null;
  if (!firma) return false;
  const clave = await crypto.subtle.importKey('raw', bytes(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', clave, firma, cuerpo); // tiempo constante
}

// Comparar los hashes evita filtrar por tiempo cuántos caracteres de la clave coinciden.
async function claveValida(pedido: Request, clave: string) {
  const dada = pedido.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (!clave || !dada) return false;
  const [a, b] = await Promise.all([dada, clave].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(s)))));
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a[i] ^ b[i];
  return dif === 0;
}

async function graph(env: Env, ruta: string, init: RequestInit = {}) {
  const r = await fetch(ruta.startsWith('https://') ? ruta : `${GRAPH}/${ruta}`, {
    ...init, headers: { authorization: `Bearer ${env.TOKEN}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!r.ok) {
    const cuerpo = await r.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(cuerpo?.error?.message ?? `Meta respondió ${r.status}`);
  }
  return r;
}

interface MensajeMeta {
  from: string; id: string; timestamp: string; type: string;
  text?: { body: string }; image?: { id: string; mime_type?: string; caption?: string };
}
interface Webhook {
  entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; contacts?: { wa_id: string; profile?: { name?: string } }[]; messages?: MensajeMeta[] } }[] }[];
}

async function descargarFoto(env: Env, id: string): Promise<{ media: ArrayBuffer | null; tipo: string | null; error: string | null }> {
  try {
    const info = await (await graph(env, id)).json() as { url: string; mime_type: string; file_size?: number };
    if ((info.file_size ?? 0) > TOPE_MEDIA) return { media: null, tipo: info.mime_type, error: 'La foto pesa más de 1,9 MB.' };
    const media = await (await graph(env, info.url)).arrayBuffer();
    if (media.byteLength > TOPE_MEDIA) return { media: null, tipo: info.mime_type, error: 'La foto pesa más de 1,9 MB.' };
    return { media, tipo: info.mime_type, error: null };
  } catch (e) {
    return { media: null, tipo: null, error: `No se pudo bajar la foto: ${(e as Error).message}` };
  }
}

async function recibir(pedido: Request, env: Env) {
  const cuerpo = await pedido.arrayBuffer();
  if (!(await firmaValida(cuerpo, pedido.headers.get('x-hub-signature-256'), env.APP_SECRET))) return json({ error: 'firma' }, 401);
  const datos = JSON.parse(new TextDecoder().decode(cuerpo)) as Webhook;
  for (const { changes = [] } of datos.entry ?? []) {
    for (const { value } of changes) {
      if (value?.metadata?.phone_number_id !== env.PHONE_NUMBER_ID) continue; // la cuenta de Meta puede tener otros números (el de Stays)
      for (const m of value?.messages ?? []) { // los "statuses" (entregado, leído) no interesan
        const ya = await env.DB.prepare('SELECT 1 FROM mensaje WHERE wamid = ?').bind(m.id).first();
        if (ya) continue; // Meta reintenta: no bajar la foto de nuevo
        const nombre = value!.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null;
        const foto = m.type === 'image' && m.image ? await descargarFoto(env, m.image.id) : { media: null, tipo: null, error: null };
        await env.DB.prepare(`INSERT OR IGNORE INTO mensaje (wamid, de, nombre, tipo, texto, media, media_tipo, media_error, recibido)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(m.id, m.from, nombre, m.type, m.text?.body ?? m.image?.caption ?? null, foto.media, foto.tipo, foto.error, Number(m.timestamp))
          .run();
      }
    }
  }
  return json({ ok: true }); // un error de D1 tira y da 500: Meta reintenta
}

async function responder(env: Env, a: string, texto: string, respondeA?: string) {
  await graph(env, `${env.PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      messaging_product: 'whatsapp', to: a, type: 'text', text: { body: texto },
      ...(respondeA ? { context: { message_id: respondeA } } : {}),
    }),
  });
}

async function paraHornera(pedido: Request, env: Env, ruta: string) {
  if (!(await claveValida(pedido, env.CLAVE_HORNERA))) return json({ error: 'La clave del Worker no es válida.' }, 401);
  if (pedido.method === 'GET' && ruta === '/pendientes') {
    const { results } = await env.DB.prepare(`SELECT wamid, de, nombre, tipo, texto, media_tipo, media_error, recibido,
      media IS NOT NULL AS tiene_media FROM mensaje ORDER BY recibido, wamid LIMIT 20`).all();
    return json(results.map((r) => ({ ...r, tiene_media: !!r.tiene_media })));
  }
  if (pedido.method === 'GET' && ruta.startsWith('/media/')) {
    const fila = await env.DB.prepare('SELECT media, media_tipo FROM mensaje WHERE wamid = ?')
      .bind(decodeURIComponent(ruta.slice(7))).first<{ media: ArrayBuffer | number[] | null; media_tipo: string | null }>();
    if (!fila?.media) return json({ error: 'Ese mensaje no tiene foto.' }, 404);
    return new Response(new Uint8Array(fila.media), { headers: { 'content-type': fila.media_tipo ?? 'application/octet-stream' } });
  }
  if (pedido.method === 'POST' && ruta === '/responder') {
    const { a, texto, responde_a } = await pedido.json() as { a?: string; texto?: string; responde_a?: string };
    if (!a || !texto) return json({ error: 'Falta a quién o qué responder.' }, 400);
    try { await responder(env, a, texto, responde_a); } catch (e) { return json({ error: (e as Error).message }, 502); }
    return json({ ok: true });
  }
  if (pedido.method === 'POST' && ruta === '/hecho') {
    const { wamids } = await pedido.json() as { wamids?: string[] };
    for (const w of wamids ?? []) await env.DB.prepare('DELETE FROM mensaje WHERE wamid = ?').bind(w).run();
    return json({ ok: true });
  }
  if (pedido.method === 'GET' && ruta === '/estado') {
    const e = await env.DB.prepare('SELECT COUNT(*) AS pendientes, MIN(recibido) AS mas_viejo FROM mensaje').first<{ pendientes: number; mas_viejo: number | null }>();
    try {
      const { display_phone_number } = await (await graph(env, `${env.PHONE_NUMBER_ID}?fields=display_phone_number`)).json() as { display_phone_number: string };
      return json({ ...e, numero: display_phone_number });
    } catch (err) {
      return json({ error: `Meta rechazó el token o el número: ${(err as Error).message}` }, 502);
    }
  }
  return json({ error: 'No existe.' }, 404);
}

// Al que espera más de 10 min (PC apagada) se le avisa una vez, así no lo vuelve a mandar creyendo que no llegó.
export async function avisarDemorados(env: Env, ahora = Date.now()) {
  const { results } = await env.DB.prepare('SELECT wamid, de FROM mensaje WHERE avisado = 0 AND recibido <= ?')
    .bind(Math.floor((ahora - AVISO_MS) / 1000)).all<{ wamid: string; de: string }>();
  for (const m of results) {
    try {
      await responder(env, m.de, RECIBIDO, m.wamid);
      await env.DB.prepare('UPDATE mensaje SET avisado = 1 WHERE wamid = ?').bind(m.wamid).run();
    } catch (e) {
      console.error('No se pudo avisar la demora de', m.wamid, e); // se reintenta en el próximo cron
    }
  }
}

export default {
  async fetch(pedido: Request, env: Env): Promise<Response> {
    const url = new URL(pedido.url);
    if (url.pathname === '/webhook' && pedido.method === 'GET') {
      const p = url.searchParams;
      return p.get('hub.mode') === 'subscribe' && p.get('hub.verify_token') === env.VERIFY_TOKEN
        ? new Response(p.get('hub.challenge') ?? '')
        : new Response('', { status: 403 });
    }
    if (url.pathname === '/webhook' && pedido.method === 'POST') return recibir(pedido, env);
    return paraHornera(pedido, env, url.pathname);
  },
  async scheduled(_evento: unknown, env: Env): Promise<void> {
    await avisarDemorados(env);
  },
};
