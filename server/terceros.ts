// Terceros: a quién se le hace una factura libre además de los propietarios (plan 095). Solo para facturar.
// ponytail: sin baja ni pantalla propia; se cargan y editan desde la ventana de la factura libre.
import type { DatabaseSync } from 'node:sqlite';
import { auditar } from './auditoria.ts';
import { validarFiscal } from './propietarios.ts';
import { sello } from './sello.ts';

const CAMPOS = 'id, razon_social, doc_tipo, doc_nro, condicion_iva, domicilio';
export interface Tercero { id: number; razon_social: string; doc_tipo: number; doc_nro: string; condicion_iva: string; domicilio: string | null }

export const listarTerceros = (db: DatabaseSync) =>
  db.prepare(`SELECT ${CAMPOS} FROM tercero ORDER BY razon_social COLLATE NOCASE`).all() as unknown as Tercero[];

export function leerTercero(db: DatabaseSync, id: number) {
  const t = db.prepare(`SELECT ${CAMPOS} FROM tercero WHERE id = ?`).get(id) as unknown as Tercero | undefined;
  if (!t) throw new Error('No existe ese tercero.');
  return t;
}

// Un mismo CUIT/DNI no se carga dos veces, ni como tercero ni si ya es de un propietario.
function validar(db: DatabaseSync, cuerpo: unknown, id: number | null) {
  const f = validarFiscal(cuerpo, { completo: true }) as Omit<Tercero, 'id'>;
  const otro = db.prepare('SELECT razon_social FROM tercero WHERE doc_tipo = ? AND doc_nro = ? AND id IS NOT ?')
    .get(f.doc_tipo, f.doc_nro, id) as { razon_social: string } | undefined;
  if (otro) throw new Error(`Ya hay un tercero con ese CUIT/DNI: ${otro.razon_social}.`);
  const propietario = db.prepare('SELECT nombre FROM propietario WHERE fiscal_doc_tipo = ? AND fiscal_doc_nro = ?')
    .get(f.doc_tipo, f.doc_nro) as { nombre: string } | undefined;
  if (propietario) throw new Error(`Ese CUIT/DNI es de ${propietario.nombre}: elegilo como propietario.`);
  return f;
}

export function crearTercero(db: DatabaseSync, cuerpo: unknown) {
  const f = validar(db, cuerpo, null);
  const id = Number(db.prepare(`INSERT INTO tercero(razon_social, doc_tipo, doc_nro, condicion_iva, domicilio, creado_en)
      VALUES (:razon_social, :doc_tipo, :doc_nro, :condicion_iva, :domicilio, :creado_en)`).run({ ...f, creado_en: sello() }).lastInsertRowid);
  auditar(db, 'tercero', id, 'alta', null, f);
  return leerTercero(db, id);
}

// Las facturas ya emitidas no cambian: guardan una copia del receptor (receptor_json).
export function editarTercero(db: DatabaseSync, id: number, cuerpo: unknown) {
  const { id: _, ...antes } = leerTercero(db, id);
  const f = validar(db, cuerpo, id);
  db.prepare(`UPDATE tercero SET razon_social = :razon_social, doc_tipo = :doc_tipo, doc_nro = :doc_nro, condicion_iva = :condicion_iva,
      domicilio = :domicilio WHERE id = :id`).run({ ...f, id });
  auditar(db, 'tercero', id, 'modificacion', antes, f);
  return leerTercero(db, id);
}
