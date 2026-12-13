// Bot de gastos por Telegram (plan 086): los chicos mandan el gasto en texto libre (y la foto del comprobante),
// Claude lo interpreta y entra con las reglas del Excel de gastos varios (cargarGasto). Corre solo en la PC servidor.
import type { DatabaseSync } from 'node:sqlite';
import * as ia from 'asistente-ia';
import { cargarGasto, contextoGastos } from './importador/gastos.ts';
import { CODIGOS_AJENOS } from './gastosAjenos.ts';
import { guardarAdjunto, leerAdjunto, vincularAdjunto } from './adjuntos.ts';
import { sello } from './sello.ts';

// ---- Telegram (Bot API por https, sin dependencias)

export interface Update {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number };
    from?: { id: number; first_name?: string; last_name?: string; username?: string };
    text?: string;
    caption?: string;
    photo?: { file_id: string; width: number }[];
    document?: unknown;
  };
}

// Lo que el bot usa de Telegram. `traer` es la fuente de mensajes: hoy getUpdates; mañana, un intermediario en la nube.
export interface Telegram {
  traer(offset: number, senal?: AbortSignal): Promise<Update[]>;
  enviar(chatId: number, texto: string, responderA?: number): Promise<void>;
  foto(fileId: string): Promise<Buffer>;
  yo(): Promise<string>; // @usuario del bot: valida el token
}

export class ErrorTelegram extends Error {
  codigo: number;
  constructor(codigo: number, mensaje: string) { super(mensaje); this.codigo = codigo; }
}

const ESPERA_LARGA = 30; // segundos que Telegram retiene getUpdates si no hay nada

export function clienteTelegram(token: string, f: typeof fetch = fetch): Telegram {
  const llamar = async (metodo: string, cuerpo: object, senal?: AbortSignal) => {
    const r = await f(`https://api.telegram.org/bot${token}/${metodo}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo), signal: senal,
    });
    const j = await r.json() as { ok: boolean; result?: unknown; error_code?: number; description?: string };
    if (j.ok) return j.result;
    if (j.error_code === 401 || j.error_code === 404) throw new ErrorTelegram(401, 'Telegram no reconoce el token del bot: revisalo en Telegram → Configurar bot.');
    if (j.error_code === 409) throw new ErrorTelegram(409, 'Este bot está abierto en otra PC: Telegram deja leerlo desde una sola. Cerralo allá o usá otro bot.');
    throw new ErrorTelegram(j.error_code ?? 0, `Telegram: ${j.description ?? 'error desconocido'}`);
  };
  return {
    traer: async (offset, senal) => await llamar('getUpdates', { offset, timeout: ESPERA_LARGA, allowed_updates: ['message'] }, senal) as Update[],
    enviar: async (chat_id, text, responderA) => {
      await llamar('sendMessage', { chat_id, text, ...(responderA ? { reply_parameters: { message_id: responderA, allow_sending_without_reply: true } } : {}) });
    },
    foto: async (file_id) => {
      const { file_path } = await llamar('getFile', { file_id }) as { file_path: string };
      const r = await f(`https://api.telegram.org/file/bot${token}/${file_path}`);
      if (!r.ok) throw new ErrorTelegram(r.status, 'No se pudo bajar la foto de Telegram.');
      return Buffer.from(await r.arrayBuffer());
    },
    yo: async () => `@${(await llamar('getMe', {}) as { username: string }).username}`,
  };
}

// ---- La IA: un mensaje → gastos o una pregunta

export const MODELO_BOT = 'claude-haiku-5-5'; // ponytail: el más barato alcanza para leer un gasto; configurable si hace falta

const REGLAS = `Leés mensajes que los empleados de Hornera (alquileres temporarios en Rosario) le mandan a un bot para anotar \
gastos que pagaron. Sacá de cada mensaje los gastos: fecha, código, descripción y monto.
- fecha: YYYY-MM-DD. Si no la dicen, es la de hoy; "ayer", "el lunes", "el 3" se cuentan desde hoy.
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

export async function interpretar(cliente: ia.ClienteIa, db: DatabaseSync, texto: string, foto: { tipo: string; datos: Uint8Array } | null, hoy: string): Promise<Interpretado> {
  const deptos = db.prepare(`SELECT codigo, nombre FROM depto WHERE estado = 'activo' ORDER BY codigo`).all() as { codigo: string; nombre: string }[];
  const contexto = [`Hoy: ${hoy}`, `Deptos: ${deptos.map((d) => `${d.codigo} (${d.nombre})`).join(', ')}`,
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
  tg: Telegram;
  ia: () => ia.ClienteIa | null; // null = falta la API key de Anthropic
  ahora?: () => Date;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const plata = (c: number) => `$ ${(c / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hoyIso = (d: Date) => sello(d).slice(0, 10);
export const SEGUIR_PREGUNTA_MS = 30 * 60_000; // la respuesta a una pregunta del bot se lee junto con el mensaje anterior

const AYUDA = 'Mandame cada gasto en un mensaje, como lo dirías: "pagué 12000 al plomero en <depto>". Si tenés la foto del comprobante, mandala con el texto. Te contesto "Anotado" cuando queda cargado; si no te contesto, no entró.';

interface Resultado { estado: 'cargado' | 'pregunta' | 'rechazado' | 'error' | 'ignorado'; respuesta: string | null; error: string | null; costo: number | null }

// Interpreta y carga. No escribe el registro del mensaje: eso lo hace quien llama (alta o reintento).
async function atender(db: DatabaseSync, m: { chat_id: number; message_id: number; texto: string; adjunto_id: number | null }, deps: DepsBot): Promise<Resultado> {
  const cliente = deps.ia();
  if (!cliente) return { estado: 'error', respuesta: 'No puedo anotar todavía: falta configurar la IA en la oficina. Mandalo más tarde.', error: 'Falta la API key de Anthropic (Asistente → Configuración).', costo: null };
  let r: Interpretado;
  try {
    r = await interpretar(cliente, db, m.texto, m.adjunto_id ? leerAdjunto(db, m.adjunto_id) : null, hoyIso(deps.ahora?.() ?? new Date()));
  } catch (e) {
    return { estado: 'error', respuesta: 'No pude anotarlo, la oficina lo va a revisar.', error: (e as Error).message, costo: null };
  }
  if (r.pregunta) return { estado: 'pregunta', respuesta: r.pregunta, error: null, costo: r.costo };

  const ctx = contextoGastos(db);
  let adjunto = m.adjunto_id;
  const renglones = r.gastos.map((g, i) => {
    const monto = Math.round(g.monto * 100);
    const que = [plata(monto), g.codigo, g.descripcion].filter(Boolean).join(' · ');
    const c = cargarGasto(db, { fecha: g.fecha, codigo: g.codigo, descripcion: g.descripcion, monto, origen: `telegram:${m.chat_id}:${m.message_id}:${i + 1}` }, ctx);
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

const nombreDe = (f: NonNullable<NonNullable<Update['message']>['from']>) =>
  [f.first_name, f.last_name].filter(Boolean).join(' ') || (f.username ? `@${f.username}` : String(f.id));

// Un update de Telegram, una sola vez (update_id). Lo de un no autorizado no se carga nunca.
export async function procesarUpdate(db: DatabaseSync, u: Update, deps: DepsBot) {
  const m = u.message;
  if (!m?.from || db.prepare('SELECT 1 FROM mensaje_telegram WHERE update_id = ?').get(u.update_id)) return;
  const ahora = deps.ahora?.() ?? new Date();
  db.prepare(`INSERT INTO contacto_telegram(id, nombre, creado_en) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre`)
    .run(m.from.id, nombreDe(m.from), sello(ahora));
  const contacto = db.prepare('SELECT estado FROM contacto_telegram WHERE id = ?').get(m.from.id) as { estado: string };
  let texto = (m.text ?? m.caption ?? '').trim();
  const registrar = (r: Resultado, adjuntoId: number | null) => db.prepare(`INSERT INTO mensaje_telegram(update_id, chat_id, message_id, contacto_id, texto, adjunto_id, estado, respuesta, error, costo_usd, creado_en)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(u.update_id, m.chat.id, m.message_id, m.from!.id, texto || null, adjuntoId, r.estado, r.respuesta, r.error, r.costo, sello(ahora));
  const contestar = async (r: Resultado) => {
    if (!r.respuesta) return;
    try { await deps.tg.enviar(m.chat.id, r.respuesta, m.message_id); } catch (e) { console.error('Telegram: no se pudo contestar', e); } // ponytail: lo anotado queda; el chico no ve la respuesta
  };
  const ignorar = async (respuesta: string | null) => { const r: Resultado = { estado: 'ignorado', respuesta, error: null, costo: null }; registrar(r, null); await contestar(r); };

  if (contacto.estado === 'bloqueado') return ignorar(null);
  if (contacto.estado === 'pendiente') return ignorar(`Hola ${nombreDe(m.from)}. Todavía no estás habilitado para anotar gastos: le avisé a la oficina para que te habilite.`);
  if (/^\/(start|ayuda|help)\b/i.test(texto)) return ignorar(AYUDA);
  if (m.document && !m.photo) return ignorar('El comprobante mandalo como foto (no como archivo), con el gasto en el texto.');

  let adjuntoId: number | null = null;
  if (m.photo?.length) {
    try { adjuntoId = guardarAdjunto(db, 'comprobante.jpg', await deps.tg.foto(m.photo.reduce((a, b) => (b.width > a.width ? b : a)).file_id)); }
    catch (e) { console.error('Telegram: no se pudo guardar la foto', e); } // el gasto entra igual, sin comprobante
  }
  // Respuesta a una pregunta del bot: se lee todo junto (y se registra junto, así un reintento o la próxima pregunta lo tienen).
  const previa = db.prepare(`SELECT id, texto, adjunto_id FROM mensaje_telegram WHERE contacto_id = ? AND chat_id = ? AND estado = 'pregunta'
    AND creado_en >= ? ORDER BY id DESC LIMIT 1`).get(m.from.id, m.chat.id, sello(new Date(ahora.getTime() - SEGUIR_PREGUNTA_MS))) as { id: number; texto: string | null; adjunto_id: number | null } | undefined;
  if (previa) {
    texto = [previa.texto, texto].filter(Boolean).join('\n');
    adjuntoId ??= previa.adjunto_id;
    db.prepare(`UPDATE mensaje_telegram SET estado = 'ignorado' WHERE id = ?`).run(previa.id); // sigue en este mensaje
  }
  const r = await atender(db, { chat_id: m.chat.id, message_id: m.message_id, texto, adjunto_id: adjuntoId }, deps);
  registrar(r, adjuntoId);
  await contestar(r);
}

// Un mensaje que falló (sin IA, sin conexión): se vuelve a interpretar con lo guardado y se le contesta al chico.
export async function reintentar(db: DatabaseSync, id: number, deps: DepsBot) {
  const m = db.prepare('SELECT chat_id, message_id, texto, adjunto_id, estado FROM mensaje_telegram WHERE id = ?').get(id) as
    { chat_id: number; message_id: number; texto: string | null; adjunto_id: number | null; estado: string } | undefined;
  if (!m) throw new Error('No existe el mensaje.');
  if (m.estado !== 'error') throw new Error('Solo se reintentan los mensajes con error.');
  const r = await atender(db, { ...m, texto: m.texto ?? '' }, deps);
  db.prepare('UPDATE mensaje_telegram SET estado = ?, respuesta = ?, error = ?, costo_usd = ? WHERE id = ?').run(r.estado, r.respuesta, r.error, r.costo, id);
  if (r.estado !== 'error' && r.respuesta) await deps.tg.enviar(m.chat_id, r.respuesta, m.message_id).catch((e) => console.error('Telegram: no se pudo contestar', e));
  return { estado: r.estado, error: r.error };
}

// ---- El bucle

export interface EstadoBot { estado: 'andando' | 'detenido' | 'error'; error: string | null }

const leerOffset = (db: DatabaseSync) =>
  Number((db.prepare(`SELECT valor FROM configuracion WHERE clave = 'telegram.offset'`).get() as { valor: string } | undefined)?.valor ?? 0);

export function arrancarBot(db: DatabaseSync, deps: DepsBot, esperaMs = 10_000) {
  const corte = new AbortController();
  const estado: EstadoBot = { estado: 'andando', error: null };
  const guardarOffset = db.prepare(`INSERT INTO configuracion(clave, valor) VALUES ('telegram.offset', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`);
  const hecho = (async () => {
    while (!corte.signal.aborted) {
      try {
        const updates = await deps.tg.traer(leerOffset(db), corte.signal);
        estado.error = null;
        for (const u of updates) {
          await procesarUpdate(db, u, deps).catch((e) => console.error(`Telegram: update ${u.update_id}`, e)); // uno roto no frena al resto
          guardarOffset.run(String(u.update_id + 1)); // después de procesar: un reinicio no lo pierde ni lo repite
        }
      } catch (e) {
        if (corte.signal.aborted) break;
        estado.error = (e as Error).message;
        if (e instanceof ErrorTelegram && (e.codigo === 401 || e.codigo === 409)) { estado.estado = 'error'; return; } // no se arregla solo
        await new Promise<void>((ok) => { // sin internet: reintenta; detener no espera la pausa
          const t = setTimeout(ok, esperaMs);
          corte.signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
        });
      }
    }
    estado.estado = 'detenido';
  })();
  return { estado: () => ({ ...estado }), detener: async () => { corte.abort(); await hecho; } };
}
