// Bot de gastos por WhatsApp (plan 088): los chicos mandan el gasto en texto libre (y la foto del comprobante),
// Claude lo interpreta y entra con las reglas del Excel de gastos varios (cargarGasto). Meta manda los mensajes a un
// Worker de Cloudflare (nube/whatsapp/), que los guarda; este bucle, en la PC servidor, los lee, los anota y contesta.
import type { DatabaseSync } from 'node:sqlite';
import * as ia from 'asistente-ia';
import { cargarGasto, contextoGastos } from './importador/gastos.ts';
import { CODIGOS_AJENOS } from './gastosAjenos.ts';
import { guardarAdjunto, leerAdjunto, vincularAdjunto } from './adjuntos.ts';
import { sello } from './sello.ts';

// ---- El Worker (https, sin dependencias)

export interface MensajeWorker {
  wamid: string;
  de: string;               // número (wa_id)
  nombre: string | null;    // nombre de perfil de WhatsApp
  tipo: string;             // text | image | audio | ...
  texto: string | null;
  media_error: string | null;
  recibido: number;         // segundos
  tiene_media: boolean;
}
export interface EstadoWorker { pendientes: number; mas_viejo: number | null; numero: string }

export interface Worker {
  pendientes(senal?: AbortSignal): Promise<MensajeWorker[]>;
  media(wamid: string): Promise<Buffer>;
  responder(a: string, texto: string, respondeA?: string): Promise<void>;
  hecho(wamids: string[]): Promise<void>;
  estado(): Promise<EstadoWorker>; // valida la URL y la clave (y, del lado del Worker, el token de Meta)
}

export class ErrorWorker extends Error {
  codigo: number;
  constructor(codigo: number, mensaje: string) { super(mensaje); this.codigo = codigo; }
}

export interface ConfigWorker { url: string; clave: string }

export function clienteWorker({ url, clave }: ConfigWorker, f: typeof fetch = fetch): Worker {
  const base = url.replace(/\/+$/, '');
  const pedir = async (ruta: string, init: RequestInit = {}) => {
    let r: Response;
    try {
      r = await f(base + ruta, { ...init, headers: { authorization: `Bearer ${clave}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ErrorWorker(0, `No se pudo conectar con el Worker (${base}): ¿hay internet?`);
    }
    if (r.ok) return r;
    const error = (await r.json().catch(() => null) as { error?: string } | null)?.error;
    if (r.status === 401) throw new ErrorWorker(401, 'La clave del Worker no es válida: revisala en Gastos por WhatsApp → Configurar.');
    throw new ErrorWorker(r.status, error ?? `El Worker respondió ${r.status}.`);
  };
  const enviar = (ruta: string, cuerpo: object) => pedir(ruta, { method: 'POST', body: JSON.stringify(cuerpo) });
  return {
    pendientes: async (senal) => await (await pedir('/pendientes', { signal: senal })).json() as MensajeWorker[],
    media: async (wamid) => Buffer.from(await (await pedir(`/media/${encodeURIComponent(wamid)}`)).arrayBuffer()),
    responder: async (a, texto, respondeA) => { await enviar('/responder', { a, texto, responde_a: respondeA }); },
    hecho: async (wamids) => { await enviar('/hecho', { wamids }); },
    estado: async () => await (await pedir('/estado')).json() as EstadoWorker,
  };
}

// ---- La IA: un mensaje → gastos o una pregunta

export const MODELO_BOT = 'claude-haiku-5-5'; // ponytail: el más barato alcanza para leer un gasto; configurable si hace falta

const REGLAS = `Leés mensajes que los empleados de Hornera (alquileres temporarios en Rosario) le mandan a un bot para anotar \
gastos que pagaron. Sacá de cada mensaje los gastos: fecha, código, descripción y monto.
- fecha: YYYY-MM-DD. Si no la dicen, es la del día en que se mandó el mensaje; "ayer", "el lunes", "el 3" se cuentan desde ese día.
- código: el de un depto de la lista (también si lo escriben en minúsculas o con espacios), un código ajeno de la lista, \
o INT si es un gasto de la empresa y no de un depto. Si no se puede saber, preguntá.
- descripción: corta, qué se pagó ("plomero", "expensas", "vidrios"). Sin el depto ni el monto.
- monto: en pesos, número positivo. "12 mil" = 12000, "12.500" = 12500, "1,5 palos" = 1500000.
- Si hay una foto de comprobante, usala para la fecha y el monto cuando el texto no los dice; si el texto y la foto \
no coinciden, preguntá.
- Un mensaje puede traer varios gastos (por ejemplo expensas de varios deptos): uno por renglón de gastos.
- Si falta el depto o el monto, o algo no se entiende, no adivines: dejá gastos vacío y en pregunta escribí una sola \
pregunta corta en español rioplatense ("¿De qué depto es?"). Si está todo, pregunta va null.
- Si el mensaje no es un gasto (un saludo, una consulta), gastos vacío y en pregunta explicá en una línea que este bot \
solo anota gastos, con un ejemplo: "pagué 12000 al plomero en <depto>".`;

const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['gastos', 'pregunta'],
  properties: {
    gastos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['fecha', 'codigo', 'descripcion', 'monto'],
        properties: { fecha: { type: 'string' }, codigo: { type: 'string' }, descripcion: { type: 'string' }, monto: { type: 'number' } },
      },
    },
    pregunta: { type: ['string', 'null'] },
  },
};

export interface Interpretado { gastos: { fecha: string; codigo: string; descripcion: string; monto: number }[]; pregunta: string | null; costo: number | null }

// `dia`: cuándo se mandó el mensaje (con la PC apagada puede leerse días después).
export async function interpretar(cliente: ia.ClienteIa, db: DatabaseSync, texto: string, foto: { tipo: string; datos: Uint8Array } | null, dia: string): Promise<Interpretado> {
  const deptos = db.prepare(`SELECT codigo, nombre FROM depto WHERE estado = 'activo' ORDER BY codigo`).all() as { codigo: string; nombre: string }[];
  const contexto = [`Mensaje mandado el: ${dia}`, `Deptos: ${deptos.map((d) => `${d.codigo} (${d.nombre})`).join(', ')}`,
    `Códigos ajenos (gastos personales de los dueños de Hornera): ${CODIGOS_AJENOS.join(', ')}`, '', `Mensaje:\n${texto || '(sin texto)'}`].join('\n');
  let r: ia.RespuestaApi;
  try {
    r = await cliente.create({
      model: MODELO_BOT, max_tokens: 4000, system: REGLAS,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
      messages: [{ role: 'user', content: [
        ...(foto ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: foto.tipo as 'image/jpeg', data: Buffer.from(foto.datos).toString('base64') } }] : []),
        { type: 'text' as const, text: contexto },
      ] }],
    });
  } catch (e) { throw new Error(ia.mensajeIa(e)); }
  const costo = ia.costo(MODELO_BOT, { entrada: r.usage.input_tokens + (r.usage.cache_creation_input_tokens ?? 0), cache: r.usage.cache_read_input_tokens ?? 0, salida: r.usage.output_tokens });
  if (r.stop_reason === 'refusal') throw new Error('La IA no quiso leer el mensaje.');
  if (r.stop_reason === 'max_tokens') throw new Error('La respuesta de la IA quedó cortada.');
  const bloque = r.content.find((b) => b.type === 'text');
  const salida = JSON.parse(bloque?.type === 'text' ? bloque.text : '{}') as Omit<Interpretado, 'costo'>;
  return validar(db, salida, costo);
}

// Lo que dice la IA no entra sin revisar: fecha real, monto positivo y un código que exista.
function validar(db: DatabaseSync, s: Omit<Interpretado, 'costo'>, costo: number | null): Interpretado {
  const gastos = Array.isArray(s.gastos) ? s.gastos : [];
  const pregunta = typeof s.pregunta === 'string' && s.pregunta.trim() ? s.pregunta.trim() : null;
  if (pregunta) return { gastos: [], pregunta, costo };
  const codigos = new Set([...(db.prepare('SELECT codigo FROM depto').all() as { codigo: string }[]).map((d) => d.codigo), ...CODIGOS_AJENOS, 'INT']);
  const malo = gastos.find((g) => !/^\d{4}-\d{2}-\d{2}$/.test(g.fecha) || Number.isNaN(Date.parse(g.fecha))
    || !(g.monto > 0) || !Number.isFinite(g.monto) || !codigos.has(String(g.codigo).trim().toUpperCase()));
  if (!gastos.length || malo) {
    return { gastos: [], pregunta: '¿Me lo mandás de nuevo con el depto, el monto y qué se pagó? Por ejemplo: "pagué 12000 al plomero en <depto>".', costo };
  }
  return { gastos: gastos.map((g) => ({ ...g, codigo: g.codigo.trim().toUpperCase(), descripcion: String(g.descripcion ?? '').trim() })), pregunta: null, costo };
}

// ---- Atender un mensaje

export interface DepsBot {
  worker: Worker;
  ia: () => ia.ClienteIa | null; // null = falta la API key de Anthropic
  ahora?: () => Date;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const plata = (c: number) => `$ ${(c / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const SEGUIR_PREGUNTA_MS = 30 * 60_000; // la respuesta a una pregunta del bot se lee junto con el mensaje anterior

const AYUDA = 'Mandame cada gasto en un mensaje, como lo dirías: "pagué 12000 al plomero en <depto>". Si tenés la foto del comprobante, mandala con el texto. Te contesto "Anotado" cuando queda cargado; si te contesto "Recibido", está en cola y lo anoto cuando la oficina se conecte: no lo mandes de nuevo.';

type EstadoMensaje = 'cargado' | 'pregunta' | 'rechazado' | 'error' | 'ignorado';
interface Resultado { estado: EstadoMensaje; respuesta: string | null; error: string | null; costo: number | null }

// Interpreta y carga. No escribe el registro del mensaje: eso lo hace quien llama (alta o reintento).
async function atender(db: DatabaseSync, m: { wamid: string; texto: string; adjunto_id: number | null; dia: string }, deps: DepsBot): Promise<Resultado> {
  const cliente = deps.ia();
  if (!cliente) return { estado: 'error', respuesta: 'No puedo anotar todavía: falta configurar la IA en la oficina. Mandalo más tarde.', error: 'Falta la API key de Anthropic (Asistente → Configuración).', costo: null };
  let r: Interpretado;
  try {
    r = await interpretar(cliente, db, m.texto, m.adjunto_id ? leerAdjunto(db, m.adjunto_id) : null, m.dia);
  } catch (e) {
    return { estado: 'error', respuesta: 'No pude anotarlo, la oficina lo va a revisar.', error: (e as Error).message, costo: null };
  }
  if (r.pregunta) return { estado: 'pregunta', respuesta: r.pregunta, error: null, costo: r.costo };

  const ctx = contextoGastos(db);
  let adjunto = m.adjunto_id;
  const renglones = r.gastos.map((g, i) => {
    const monto = Math.round(g.monto * 100);
    const que = [plata(monto), g.codigo, g.descripcion].filter(Boolean).join(' · ');
    const c = cargarGasto(db, { fecha: g.fecha, codigo: g.codigo, descripcion: g.descripcion, monto, origen: `whatsapp:${m.wamid}:${i + 1}` }, ctx);
    if (c.resultado === 'importado') {
      if (adjunto && c.movimientoId) { vincularAdjunto(db, c.movimientoId, adjunto); adjunto = null; } // la foto va al primero
      return { ok: true, texto: `Anotado: ${que} (${MESES[Number(g.fecha.slice(5, 7)) - 1]})` };
    }
    if (c.resultado === 'ajeno') return { ok: true, texto: `Anotado en gastos personales: ${que}` };
    if (c.resultado === 'repetido') return { ok: true, texto: `Ese ya estaba anotado: ${que}` };
    if (c.resultado === 'anterior') return { ok: false, texto: `No lo anoté: ${que} es de un mes ya cerrado. Avisale a la oficina.` };
    return { ok: false, texto: `No lo anoté: ${que}. ${c.avisos.join(' ') || 'Avisale a la oficina.'}`.replace(', no se importa.', '.') };
  });
  const ok = renglones.some((x) => x.ok);
  return { estado: ok ? 'cargado' : 'rechazado', respuesta: renglones.map((x) => x.texto).join('\n'), error: ok ? null : renglones.map((x) => x.texto).join(' '), costo: r.costo };
}

const diaDe = (recibido: number) => sello(new Date(recibido * 1000)).slice(0, 10); // en hora local

// Un mensaje del Worker, una sola vez (wamid). Lo de un no autorizado no se carga nunca. No contesta: eso lo hace
// `contestar`, así un corte entre los dos no carga dos veces ni deja al chico sin respuesta.
export async function procesarMensaje(db: DatabaseSync, m: MensajeWorker, deps: DepsBot) {
  if (db.prepare('SELECT 1 FROM mensaje_whatsapp WHERE wamid = ?').get(m.wamid)) return;
  const ahora = deps.ahora?.() ?? new Date();
  const recibido = new Date(m.recibido * 1000);
  db.prepare(`INSERT INTO contacto_whatsapp(numero, nombre, creado_en) VALUES (?, ?, ?)
    ON CONFLICT(numero) DO UPDATE SET nombre = excluded.nombre`).run(m.de, m.nombre?.trim() || m.de, sello(ahora));
  const contacto = db.prepare('SELECT nombre, estado FROM contacto_whatsapp WHERE numero = ?').get(m.de) as { nombre: string; estado: string };
  let texto = (m.texto ?? '').trim();
  const registrar = (r: Resultado, adjuntoId: number | null) => db.prepare(`INSERT INTO mensaje_whatsapp(wamid, contacto, texto, adjunto_id, estado,
    respuesta, error, costo_usd, recibido_en, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(m.wamid, m.de, texto || null, adjuntoId, r.estado, r.respuesta, r.error, r.costo, sello(recibido), sello(ahora));
  const ignorar = (respuesta: string | null) => registrar({ estado: 'ignorado', respuesta, error: null, costo: null }, null);

  if (contacto.estado === 'bloqueado') return ignorar(null);
  if (contacto.estado === 'pendiente') return ignorar(`Hola ${contacto.nombre}. Todavía no estás habilitado para anotar gastos: le avisé a la oficina para que te habilite.`);
  if (m.tipo !== 'text' && m.tipo !== 'image') return ignorar('Por ahora solo leo texto y fotos: mandame el gasto escrito y, si tenés, la foto del comprobante.');
  if (/^\/?(ayuda|help)\b/i.test(texto)) return ignorar(AYUDA);

  let adjuntoId: number | null = null;
  if (m.tiene_media) {
    try { adjuntoId = guardarAdjunto(db, 'comprobante', await deps.worker.media(m.wamid)); }
    catch (e) { console.error('WhatsApp: no se pudo guardar la foto', e); } // el gasto entra igual, sin comprobante
  }
  // Respuesta a una pregunta del bot: se lee todo junto (y se registra junto, así un reintento o la próxima pregunta lo tienen).
  const previa = db.prepare(`SELECT id, texto, adjunto_id FROM mensaje_whatsapp WHERE contacto = ? AND estado = 'pregunta'
    AND recibido_en >= ? ORDER BY id DESC LIMIT 1`).get(m.de, sello(new Date(recibido.getTime() - SEGUIR_PREGUNTA_MS))) as
    { id: number; texto: string | null; adjunto_id: number | null } | undefined;
  if (previa) {
    texto = [previa.texto, texto].filter(Boolean).join('\n');
    adjuntoId ??= previa.adjunto_id;
    db.prepare(`UPDATE mensaje_whatsapp SET estado = 'ignorado' WHERE id = ?`).run(previa.id); // sigue en este mensaje
  }
  const r = await atender(db, { wamid: m.wamid, texto, adjunto_id: adjuntoId, dia: diaDe(m.recibido) }, deps);
  if (m.media_error && r.respuesta) r.respuesta += `\n(La foto no llegó: ${m.media_error})`;
  registrar(r, adjuntoId);
}

// Manda la respuesta guardada si todavía no salió. Un rechazo de Meta (número dado de baja, etc.) no se reintenta:
// trabaría la cola. Sin conexión con el Worker, tira y el bucle lo prueba en la próxima vuelta.
export async function contestar(db: DatabaseSync, wamid: string, deps: DepsBot) {
  const m = db.prepare(`SELECT id, contacto, respuesta FROM mensaje_whatsapp WHERE wamid = ? AND respondido = 0 AND respuesta IS NOT NULL`)
    .get(wamid) as { id: number; contacto: string; respuesta: string } | undefined;
  if (!m) return;
  try {
    await deps.worker.responder(m.contacto, m.respuesta, wamid);
  } catch (e) {
    // 0 = sin conexión; 401 = clave; 5xx salvo 502 = el Worker. El 502 (y un 4xx) es un rechazo de Meta: no se reintenta.
    const reintentable = !(e instanceof ErrorWorker) || e.codigo === 0 || e.codigo === 401 || (e.codigo >= 500 && e.codigo !== 502);
    if (reintentable) throw e;
    console.error(`WhatsApp: Meta no aceptó la respuesta a ${wamid}`, e);
  }
  db.prepare('UPDATE mensaje_whatsapp SET respondido = 1 WHERE id = ?').run(m.id);
}

// Un mensaje que falló (sin IA, sin conexión): se vuelve a interpretar con lo guardado y se le contesta al chico.
export async function reintentar(db: DatabaseSync, id: number, deps: DepsBot) {
  const m = db.prepare('SELECT wamid, texto, adjunto_id, estado, recibido_en FROM mensaje_whatsapp WHERE id = ?').get(id) as
    { wamid: string; texto: string | null; adjunto_id: number | null; estado: string; recibido_en: string } | undefined;
  if (!m) throw new Error('No existe el mensaje.');
  if (m.estado !== 'error') throw new Error('Solo se reintentan los mensajes con error.');
  const r = await atender(db, { wamid: m.wamid, texto: m.texto ?? '', adjunto_id: m.adjunto_id, dia: m.recibido_en.slice(0, 10) }, deps);
  db.prepare('UPDATE mensaje_whatsapp SET estado = ?, respuesta = ?, error = ?, costo_usd = ?, respondido = 0 WHERE id = ?')
    .run(r.estado, r.respuesta, r.error, r.costo, id);
  if (r.estado !== 'error') await contestar(db, m.wamid, deps).catch((e) => console.error('WhatsApp: no se pudo contestar', e));
  return { estado: r.estado, error: r.error };
}

// ---- El bucle

export interface EstadoBot { estado: 'andando' | 'detenido' | 'error'; error: string | null }

export function arrancarBot(db: DatabaseSync, deps: DepsBot, esperaMs = 10_000) {
  const corte = new AbortController();
  const estado: EstadoBot = { estado: 'andando', error: null };
  const pausa = () => new Promise<void>((ok) => { // detener no espera la pausa
    if (corte.signal.aborted) return ok(); // detenido mientras se pedían los pendientes
    const t = setTimeout(ok, esperaMs);
    corte.signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
  });
  const hecho = (async () => {
    while (!corte.signal.aborted) {
      try {
        const lista = await deps.worker.pendientes(corte.signal);
        estado.error = null;
        for (const m of lista) {
          try {
            await procesarMensaje(db, m, deps);
          } catch (e) { // un error inesperado no traba la cola: queda en error para reintentar desde la pantalla
            console.error(`WhatsApp: mensaje ${m.wamid}`, e);
            db.prepare(`INSERT OR IGNORE INTO contacto_whatsapp(numero, nombre, creado_en) VALUES (?, ?, ?)`).run(m.de, m.nombre || m.de, sello());
            db.prepare(`INSERT OR IGNORE INTO mensaje_whatsapp(wamid, contacto, texto, estado, error, recibido_en, creado_en)
              VALUES (?, ?, ?, 'error', ?, ?, ?)`).run(m.wamid, m.de, m.texto, (e as Error).message, sello(new Date(m.recibido * 1000)), sello());
          }
          await contestar(db, m.wamid, deps);
          await deps.worker.hecho([m.wamid]); // recién acá sale del Worker: un corte antes lo vuelve a traer, sin repetir nada
        }
        if (lista.length < 20) await pausa(); // si vino lleno, hay más esperando
      } catch (e) {
        if (corte.signal.aborted) break;
        estado.error = (e as Error).message;
        if (e instanceof ErrorWorker && e.codigo === 401) { estado.estado = 'error'; return; } // no se arregla solo
        await pausa(); // sin internet o el Worker caído: reintenta
      }
    }
    estado.estado = 'detenido';
  })();
  return { estado: () => ({ ...estado }), detener: async () => { corte.abort(); await hecho; } };
}
