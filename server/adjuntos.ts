// Comprobantes (foto o PDF) de los movimientos (planes 068 y 091). Viven en la base: viajan en el backup y las terminales
// los ven por la API. Uno sin movimiento es uno subido que todavía no se guardó con ninguno, o uno quitado.
import type { DatabaseSync } from 'node:sqlite';
import { sello } from './sello.ts';

export const MAX_ADJUNTO = 6 * 1024 * 1024; // las fotos llegan achicadas por el navegador; esto es para los PDF

// El tipo sale de los primeros bytes, no del nombre del archivo.
function tipoDe(b: Buffer) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

export function guardarAdjunto(db: DatabaseSync, nombre: unknown, datos: Buffer): number {
  if (!datos.length) throw new Error('Falta el archivo.');
  if (datos.length > MAX_ADJUNTO) throw new Error('El archivo pesa más de 6 MB.');
  const tipo = tipoDe(datos);
  if (!tipo) throw new Error('Solo se pueden adjuntar fotos (JPG, PNG o WEBP) o PDF.');
  const n = (typeof nombre === 'string' && nombre.trim().slice(0, 120)) || 'comprobante';
  return Number(db.prepare('INSERT INTO adjunto(nombre, tipo, datos, bytes, creado_en) VALUES (?, ?, ?, ?, ?)')
    .run(n, tipo, datos, datos.length, sello()).lastInsertRowid);
}

export function leerAdjunto(db: DatabaseSync, id: number) {
  const a = db.prepare('SELECT nombre, tipo, datos FROM adjunto WHERE id = ?').get(id) as { nombre: string; tipo: string; datos: Uint8Array } | undefined;
  if (!a) throw new Error('No existe el comprobante.');
  return a;
}

export interface Adjunto { id: number; nombre: string }

export const adjuntosDe = (db: DatabaseSync, movimientoId: number) => db.prepare(`SELECT a.id, a.nombre FROM adjunto_movimiento am
  JOIN adjunto a ON a.id = am.adjunto_id WHERE am.movimiento_id = ? ORDER BY a.id`).all(movimientoId) as unknown as Adjunto[];

// Columna JSON con los comprobantes del movimiento `m` ([{id, nombre}]), para los listados.
export const SQL_ADJUNTOS = `(SELECT json_group_array(json_object('id', a.id, 'nombre', a.nombre)) FROM
  (SELECT a.id, a.nombre FROM adjunto_movimiento am JOIN adjunto a ON a.id = am.adjunto_id WHERE am.movimiento_id = m.id ORDER BY a.id) a)`;

// Deja al movimiento con exactamente esos comprobantes (plan 091: varios, y uno puede ser de varios movimientos).
// Los que ya estaban conservan su fecha de vínculo; el que se quita queda suelto si no es de otro movimiento.
export function ponerAdjuntos(db: DatabaseSync, movimientoId: number, ids: unknown) {
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x))) throw new Error('Los comprobantes van como una lista de números.');
  const existe = db.prepare('SELECT 1 FROM adjunto WHERE id = ?');
  for (const id of ids) if (!existe.get(id)) throw new Error(`No existe el comprobante #${id}.`);
  const lista = JSON.stringify([...new Set(ids)]);
  // ponytail: creado_en hace de "suelto desde" para la purga: el que queda suelto acá arranca sus 30 días ahora (plan 092).
  db.prepare(`UPDATE adjunto SET creado_en = ? WHERE id IN (SELECT adjunto_id FROM adjunto_movimiento WHERE movimiento_id = ?
    AND adjunto_id NOT IN (SELECT value FROM json_each(?))) AND id NOT IN (SELECT adjunto_id FROM adjunto_movimiento WHERE movimiento_id <> ?)`)
    .run(sello(), movimientoId, lista, movimientoId);
  db.prepare('DELETE FROM adjunto_movimiento WHERE movimiento_id = ? AND adjunto_id NOT IN (SELECT value FROM json_each(?))').run(movimientoId, lista);
  db.prepare(`INSERT OR IGNORE INTO adjunto_movimiento(adjunto_id, movimiento_id, vinculado_en)
    SELECT value, ?, ? FROM json_each(?)`).run(movimientoId, sello(), lista);
}

// Los sueltos de más de 30 días: subidos al asistente y nunca confirmados, o reemplazados.
// La foto de un mensaje de WhatsApp que no se pudo cargar queda: es lo que se reintenta o se carga a mano (plan 088).
export function purgarAdjuntos(db: DatabaseSync, ahora = new Date()) {
  return Number(db.prepare(`DELETE FROM adjunto WHERE NOT EXISTS (SELECT 1 FROM adjunto_movimiento am WHERE am.adjunto_id = adjunto.id) AND creado_en < ?
    AND id NOT IN (SELECT adjunto_id FROM mensaje_whatsapp WHERE adjunto_id IS NOT NULL AND estado IN ('error', 'pregunta', 'rechazado'))`)
    .run(sello(new Date(ahora.getTime() - 30 * 864e5))).changes);
}
