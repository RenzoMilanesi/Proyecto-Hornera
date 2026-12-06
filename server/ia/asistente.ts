// Asistente con IA (plan 061): contesta preguntas con Claude y propone cambios en tarjetas.
// El motor (bucle, modelos, precios, errores de la API) es el paquete asistente-ia, compartido con el Sistema
// Odontológico y ROBLE; acá quedan las reglas, las herramientas, las tarjetas y lo que se guarda.
import type { DatabaseSync } from 'node:sqlite';
import type Anthropic from '@anthropic-ai/sdk';
import * as ia from 'asistente-ia';
import { capitulosManual, herramientas } from './herramientas.ts';
import { resumenPropuesta, type Propuesta } from './propuestas.ts';
import { sello } from '../sello.ts';

// Dónde vive la API key de Anthropic: en Electron, almacenClave del paquete (cifrada fuera de la base).
export type AlmacenClaveIa = ReturnType<typeof ia.almacenClave>;
export type ClienteIa = ia.ClienteIa;
export type Usada = ia.Uso;
export const { MODELOS, ESFUERZOS, MAX_VUELTAS, MAX_RESULTADO, costo, clienteAnthropic } = ia;

const leerValor = (db: DatabaseSync, clave: string) =>
  (db.prepare('SELECT valor FROM configuracion WHERE clave = ?').get(clave) as { valor: string } | undefined)?.valor;

export function configIa(db: DatabaseSync) {
  return { modelo: leerValor(db, 'ia.modelo') ?? ia.MODELO_POR_DEFECTO, esfuerzo: leerValor(db, 'ia.esfuerzo') ?? ia.ESFUERZO_POR_DEFECTO };
}

export function guardarConfigIa(db: DatabaseSync, cuerpo: unknown) {
  const { modelo, esfuerzo } = (cuerpo ?? {}) as Record<string, unknown>;
  if (modelo !== undefined && !MODELOS.includes(modelo as string)) throw new Error('Modelo desconocido');
  if (esfuerzo !== undefined && !ESFUERZOS.includes(esfuerzo as string)) throw new Error('Esfuerzo desconocido');
  const poner = db.prepare('INSERT INTO configuracion(clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor');
  if (modelo !== undefined) poner.run('ia.modelo', modelo as string);
  if (esfuerzo !== undefined) poner.run('ia.esfuerzo', esfuerzo as string);
  return configIa(db);
}

const REGLAS = `Sos el asistente de Hornera, una empresa de alquileres temporarios de Rosario que administra deptos de propietarios: \
cobra las reservas (Airbnb, Booking, directas), paga los gastos y cada mes le liquida a cada propietario lo que le corresponde, \
menos los honorarios de Hornera. La app reemplaza al Google Sheet de liquidaciones.
Hornera gana dos cosas: los honorarios (su comisión) y los costos operativos (la tarifa por estadía que le descuenta al \
propietario por limpieza, lavandería, blanquería y gestión). Para Hornera los costos operativos son un ingreso, no un gasto. \
Resultado de Hornera = honorarios + costos operativos + gastos de la empresa (negativos): es el total_ars de resumen_hornera.

Reglas:
- Respondé en español rioplatense, corto y claro. Quien pregunta trabaja en la oficina, no es programador.
- Escribí en Markdown: el dato principal en **negrita** al principio; tablas para comparar varios deptos o meses, con las columnas de números alineadas a la derecha (|---:|); títulos (##) solo si la respuesta es larga.
- Todo número sale de una herramienta. Nunca inventes ni estimes un dato: si ninguna herramienta lo da, decilo.
- No hagas cuentas de cabeza: un total, diferencia o promedio que la herramienta no trae, calculalo con consulta_sql (p. ej. SELECT 608200 + 87500). Para una cantidad, contá las filas de la tabla que vas a mostrar.
- Las herramientas devuelven la plata en CENTAVOS: dividí por 100. Mostrá los montos con $ (o US$), punto de miles y coma decimal: $ 1.234.567,89.
- No menciones ids internos ni nombres de tablas; hablá de deptos por su código y de propietarios por su nombre.
- No guardás nada vos. Para cargar, corregir o anular movimientos y gastos personales, cambiar la ficha de un depto, traer un mes de Stays o poner la cotización, usá las herramientas proponer_*: arman una tarjeta que la persona confirma con un botón. Nunca digas que algo quedó guardado: decí que está la tarjeta para confirmar.
- Antes de proponer, si falta un dato (la cuenta, el concepto, el depto, el mes), preguntalo: no lo adivines. Los ids para corregir salen de las herramientas de consulta.
- Si el pedido habla de algo que puede estar cargado ("la cena del 11/10 fue de…", "el internet de ZEB eran…"), primero buscalo con movimientos o gastos_personales: si está, proponé corregirlo; si no está, preguntá si es uno nuevo.
- En un mes cerrado no se puede cargar, corregir ni anular nada: no lo ofrezcas. Ofrecé cargarlo en el mes abierto, o decí que primero hay que reabrir el mes en Liquidación (si no tiene pagos).
- Cerrar o reabrir el mes no lo podés proponer: explicá qué falta (cotización, mes anterior cerrado, avisos) y que se hace en la pantalla Liquidación. Pagar o facturar, tampoco: decí en qué pantalla se hace.
- Si la pregunta trae un comprobante adjunto, leé fecha, importe y concepto de ahí; lo que no se lee bien, decilo en vez de suponerlo.
- Para dudas de cómo se usa la app, leé el capítulo que corresponda con la herramienta manual (índice abajo): no contestes de memoria.
- El primer renglón de cada pregunta dice en qué pantalla y mes está la persona, y la fecha de hoy.`;

// esfuerzo: el de la configuración salvo "Pensar más", que repite la pregunta con alto en una conversación nueva (plan 066).
// adjuntos: comprobantes subidos al panel (plan 068), por id.
export interface Pregunta { conversacion_id?: number | null; pregunta: string; pantalla: string; mes: string; esfuerzo?: string; adjuntos?: number[] }

// El historial guarda el comprobante como un renglón "[Comprobante adjunto #id: nombre]"; la imagen o el PDF se arman
// desde la tabla en cada pedido. Así mensajes_json no crece y el prefijo es siempre el mismo (caché).
const ADJUNTO = /^\[Comprobante adjunto #(\d+): [^\]]*\]$/gm;
function conAdjuntos(db: DatabaseSync, mensajes: Anthropic.Beta.BetaMessageParam[]): Anthropic.Beta.BetaMessageParam[] {
  return mensajes.map((m) => {
    if (m.role !== 'user' || typeof m.content !== 'string' || !m.content.match(ADJUNTO)) return m;
    const bloques = [...m.content.matchAll(ADJUNTO)].map(([, id]): Anthropic.Beta.BetaContentBlockParam => {
      const a = db.prepare('SELECT tipo, datos FROM adjunto WHERE id = ?').get(Number(id)) as { tipo: string; datos: Uint8Array } | undefined;
      if (!a) return { type: 'text', text: `(El comprobante #${id} ya no está en la app.)` };
      const data = Buffer.from(a.datos).toString('base64');
      return a.tipo === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
        : { type: 'image', source: { type: 'base64', media_type: a.tipo as 'image/jpeg' | 'image/png' | 'image/webp', data } };
    });
    return { role: 'user', content: [...bloques, { type: 'text', text: m.content }] };
  });
}
export async function preguntar(db: DatabaseSync, cliente: ClienteIa, pc: string, p: Pregunta, hoy = new Date().toLocaleDateString('sv')) {
  if (typeof p.pregunta !== 'string' || !p.pregunta.trim()) throw new Error('Falta la pregunta');
  const conv = p.conversacion_id == null ? null
    : db.prepare('SELECT id, mensajes_json FROM conversacion_ia WHERE id = ? AND pc = ?').get(p.conversacion_id, pc) as { id: number; mensajes_json: string } | undefined;
  if (p.conversacion_id != null && !conv) throw new Error('No existe la conversación');

  const { modelo, esfuerzo: elegido } = configIa(db);
  const esfuerzo = p.esfuerzo ?? elegido;
  if (!ESFUERZOS.includes(esfuerzo)) throw new Error('Esfuerzo desconocido');
  // Las proponer_* arman la tarjeta (se guarda al final, con la respuesta) y le devuelven al modelo su resumen.
  const propuestas: Propuesta[] = [];
  const lista = herramientas(db).map((h): ia.Herramienta => ({
    definicion: h.definicion,
    correr: async (entrada) => {
      const r = await h.correr(db, entrada as Record<string, unknown>);
      if (!h.definicion.name.startsWith('proponer_')) return r;
      const pr = (r as { propuesta: Propuesta }).propuesta;
      propuestas.push(pr);
      return resumenPropuesta(pr);
    },
  }));
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: 'text', text: REGLAS },
    { type: 'text', text: `Índice del manual de usuario:\n${capitulosManual().map((c) => c.titulo).join('\n') || '(no disponible)'}`, cache_control: { type: 'ephemeral' } },
  ];
  // Lo que la persona hizo con las tarjetas desde la respuesta anterior (plan 068): se agrega al final, el historial no se toca.
  const resueltas = conv ? db.prepare(`SELECT datos_json, estado, resultado FROM propuesta_ia WHERE conversacion_id = ? AND estado <> 'pendiente'
    AND resuelta_en > (SELECT max(creada_en) FROM respuesta_ia WHERE conversacion_id = ?) ORDER BY id`).all(conv.id, conv.id) as { datos_json: string; estado: string; resultado: string | null }[] : [];
  const tarjetas = resueltas.map((r) => `«${JSON.parse(r.datos_json).titulo}» ${r.estado}${r.estado === 'fallida' && r.resultado ? ` (${r.resultado})` : ''}`).join('; ');
  const adjuntos = (p.adjuntos ?? []).map((id) => {
    const a = db.prepare('SELECT id, nombre FROM adjunto WHERE id = ?').get(Number(id)) as { id: number; nombre: string } | undefined;
    if (!a) throw new Error('No existe el comprobante adjunto: volvé a subirlo.');
    return `\n[Comprobante adjunto #${a.id}: ${a.nombre.replace(/[\]\n]/g, ' ')}]`;
  }).join('');
  // Historial tal cual vino de la API (incluidos los bloques de thinking): solo se agrega al final.
  const mensajes: Anthropic.Beta.BetaMessageParam[] = [...(conv ? JSON.parse(conv.mensajes_json) : []), { role: 'user', content: ia.armarPregunta(
    [`[Pantalla: ${p.pantalla || '—'} · Mes: ${p.mes || '—'} · Hoy: ${hoy}${tarjetas ? ` · Tarjetas: ${tarjetas}` : ''}]`],
    `${p.pregunta.trim()}${adjuntos ? `\n${adjuntos}` : ''}`) }];

  const r = await ia.preguntar(cliente, { modelo, esfuerzo, system, herramientas: lista, mensajes, prepararMensajes: (m) => conAdjuntos(db, m) });
  // ponytail: un rechazo no se guarda (puede venir sin contenido y el historial quedaría inválido); tampoco su costo.
  if (r.rechazada) return { conversacion_id: conv?.id ?? null, texto: r.texto, modelo: r.modelo, esfuerzo, tokens: r.tokens, costo: r.costo, herramientas: r.usadas, propuestas: [] };

  const ahora = sello();
  const id = conv?.id ?? Number(db.prepare(`INSERT INTO conversacion_ia(pc, titulo, mensajes_json, creada_en, actualizada_en) VALUES (?, ?, '[]', ?, ?)`)
    .run(pc, p.pregunta.trim().replace(/\s+/g, ' ').slice(0, 60), ahora, ahora).lastInsertRowid);
  db.prepare('UPDATE conversacion_ia SET mensajes_json = ?, actualizada_en = ? WHERE id = ?').run(JSON.stringify(r.mensajes), ahora, id);
  db.prepare(`INSERT INTO respuesta_ia(conversacion_id, modelo, esfuerzo, tokens_entrada, tokens_cache, tokens_salida, herramientas_json, creada_en)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, r.modelo, esfuerzo, r.tokens.entrada, r.tokens.cache, r.tokens.salida, JSON.stringify(r.usadas), ahora);
  const insertar = db.prepare('INSERT INTO propuesta_ia(conversacion_id, tipo, accion, datos_json, antes_json, creada_en) VALUES (?, ?, ?, ?, ?, ?)');
  for (const pr of propuestas) {
    insertar.run(id, pr.tipo, pr.accion, JSON.stringify({ args: pr.args, titulo: pr.titulo, campos: pr.campos }), pr.antes == null ? null : JSON.stringify(pr.antes), ahora);
  }
  return { conversacion_id: id, texto: r.texto, modelo: r.modelo, esfuerzo, tokens: r.tokens, costo: r.costo, herramientas: r.usadas, propuestas: propuestasDe(db, id).filter((x) => x.creada_en === ahora) };
}

// ---- Historial (paso 5): lo que ve el panel. Cada pregunta guardada tiene su fila en respuesta_ia, en el mismo orden.

export const conversacionesIa = (db: DatabaseSync, pc: string) =>
  db.prepare('SELECT id, titulo, actualizada_en FROM conversacion_ia WHERE pc = ? ORDER BY actualizada_en DESC').all(pc);

export function conversacionIa(db: DatabaseSync, pc: string, id: number) {
  const conv = db.prepare('SELECT id, titulo, mensajes_json FROM conversacion_ia WHERE id = ? AND pc = ?').get(id, pc) as { id: number; titulo: string; mensajes_json: string } | undefined;
  if (!conv) throw new Error('No existe la conversación');
  const turnos = ia.turnos(JSON.parse(conv.mensajes_json)).map(({ pregunta, texto }) => ({ pregunta, texto }));
  const respuestas = db.prepare('SELECT modelo, esfuerzo, tokens_entrada, tokens_cache, tokens_salida, herramientas_json, creada_en FROM respuesta_ia WHERE conversacion_id = ? ORDER BY id').all(id) as
    { modelo: string; esfuerzo: string; tokens_entrada: number; tokens_cache: number; tokens_salida: number; herramientas_json: string; creada_en: string }[];
  const propuestas = propuestasDe(db, id);
  return {
    id: conv.id, titulo: conv.titulo,
    turnos: turnos.map((t, i) => {
      const r = respuestas[i];
      if (!r) return t;
      const tokens = { entrada: r.tokens_entrada, cache: r.tokens_cache, salida: r.tokens_salida };
      return { ...t, modelo: r.modelo, esfuerzo: r.esfuerzo, tokens, costo: costo(r.modelo, tokens), herramientas: JSON.parse(r.herramientas_json) as Usada[],
        propuestas: propuestas.filter((x) => x.creada_en === r.creada_en) };
    }),
  };
}

// Las tarjetas de una conversación (plan 068), con lo necesario para dibujarlas.
export function propuestasDe(db: DatabaseSync, conversacionId: number) {
  return (db.prepare('SELECT id, tipo, accion, datos_json, estado, resultado, creada_en FROM propuesta_ia WHERE conversacion_id = ? ORDER BY id').all(conversacionId) as
    { id: number; tipo: string; accion: string; datos_json: string; estado: string; resultado: string | null; creada_en: string }[])
    .map(({ datos_json, ...x }) => ({ ...x, ...(JSON.parse(datos_json) as { args: Record<string, unknown>; titulo: string; campos: [string, string, string?][] }) }));
}

export function borrarConversacionIa(db: DatabaseSync, pc: string, id: number) {
  if (!db.prepare('DELETE FROM conversacion_ia WHERE id = ? AND pc = ?').run(id, pc).changes) throw new Error('No existe la conversación');
}

// Lo gastado desde el 1 del mes (hora local), para Herramientas → Asistente (plan 066). Según PRECIOS: el número real está en la consola.
export function gastoIaMes(db: DatabaseSync, ahora = new Date()) {
  const desde = sello(new Date(ahora.getFullYear(), ahora.getMonth(), 1));
  const filas = db.prepare('SELECT modelo, tokens_entrada, tokens_cache, tokens_salida FROM respuesta_ia WHERE datetime(creada_en) >= datetime(?)').all(desde) as
    { modelo: string; tokens_entrada: number; tokens_cache: number; tokens_salida: number }[];
  const total = filas.reduce((s, r) => s + (costo(r.modelo, { entrada: r.tokens_entrada, cache: r.tokens_cache, salida: r.tokens_salida }) ?? 0), 0);
  return { preguntas: filas.length, costo: total };
}
