// Mails a los propietarios (plan 084): la liquidación, la factura y los comprobantes de transferencia del mes (plan 091),
// en lote, por la cuenta de Gmail de la oficina.
// Acá: qué se manda a quién y con qué texto. Generar los PDF y mandar lo hace la ruta (server/app.ts) con lo que inyecta Electron.
import type { DatabaseSync } from 'node:sqlite';
import { listarTransferencias } from './liquidacion/pagos.ts';
import { sello } from './sello.ts';
import { esMail } from './propietarios.ts';
import { LETRA_CBTE } from './fiscal.ts';

export interface CuentaMail { usuario: string; clave: string }  // clave = contraseña de aplicación de Gmail
export interface AlmacenCuentaMail { leer(): CuentaMail | null; guardar(c: CuentaMail): void }
export interface Mensaje { to: string[]; subject: string; text: string; attachments: { filename: string; content: Buffer }[] }
export interface Mailer { cuenta: AlmacenCuentaMail; enviar(cuenta: CuentaMail, m: Mensaje): Promise<void> }

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const POR_DEFECTO = {
  asunto: 'Liquidación {mes} - Hornera',
  cuerpo: 'Hola {nombre}:\n\nTe enviamos {adjuntos} de {mes}.\n\nCualquier duda, respondé este mail.\n\nSaludos,\nHornera',
};
// Separados como al guardarlos en Propietarios; los del Excel llegan en texto libre.
export function listaDeMails(texto: string | null) {
  const todos = (texto ?? '').split(/[;,\s]+/).filter(Boolean);
  return { validos: todos.filter(esMail), invalidos: todos.filter((m) => !esMail(m)) };
}

function validarMes(mes: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error(`El mes "${mes}" no es válido (AAAA-MM).`);
}
const mesEnPalabras = (mes: string) => `${MESES[Number(mes.slice(5)) - 1]} ${mes.slice(0, 4)}`;

export interface AEnviar {
  incluidos: { propietarioId: number; propietario: string; mails: string; deptos: string[]; facturas: { id: number; cbte_tipo: number; punto_venta: number; numero: number }[];
    aviso: string | null; enviado: string | null;
    comprobantes: { id: number; nombre: string }[];  // de los pagos y adelantos del mes, sin repetir y con el nombre del mail
    sinComprobante: number;                           // pagos y adelantos sin comprobante (aviso, no frena)
    nuevos: boolean }[];                              // hay un comprobante vinculado después del último envío: se reenvía
  excluidos: { propietarioId: number; propietario: string; motivo: string }[];
}

// Pago o adelanto vigente del propietario en el mes, con los ids de sus comprobantes.
interface Mov { id: number; codigo: string; fecha: string; adelanto: boolean; adjuntos: number[] }
const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// "Transferencia AAA BBB 10-06-2026.pdf": los deptos que cubre y la fecha del primer movimiento; "Adelanto …" si solo
// cubre adelantos. Uno compartido va una vez; dos con el mismo nombre se numeran.
export function nombrarComprobantes(db: DatabaseSync, movs: Mov[]) {
  const porId = new Map<number, Mov[]>();
  for (const m of movs) for (const id of m.adjuntos) porId.set(id, [...(porId.get(id) ?? []), m]);
  const tipoDe = db.prepare('SELECT tipo FROM adjunto WHERE id = ?');
  const usados = new Map<string, number>();
  return [...porId].sort(([a], [b]) => a - b).map(([id, ms]) => {
    const deptos = [...new Set(ms.map((m) => m.codigo))].sort().join(' ');
    const [a, me, d] = ms.map((m) => m.fecha).sort()[0].split('-');
    const base = `${ms.every((m) => m.adelanto) ? 'Adelanto' : 'Transferencia'} ${deptos} ${d}-${me}-${a}`;
    const n = (usados.get(base) ?? 0) + 1;
    usados.set(base, n);
    return { id, nombre: `${base}${n > 1 ? ` (${n})` : ''}.${EXTENSION[(tipoDe.get(id) as { tipo: string }).tipo]}` };
  });
}

export function aEnviar(db: DatabaseSync, mes: string): AEnviar {
  validarMes(mes);
  const mailsDe = db.prepare('SELECT mails FROM propietario WHERE id = ?');
  const enviadoDe = db.prepare('SELECT max(fecha) f FROM envio_mail WHERE mes = ? AND propietario_id = ? AND error IS NULL');
  const porProp = new Map<number, AEnviar['incluidos'][number] & { invalidos: string[]; movs: Mov[] }>();
  for (const t of listarTransferencias(db, mes)) {
    if (t.esHornera) continue;
    const lista = listaDeMails((mailsDe.get(t.propietarioId) as { mails: string | null }).mails);
    const p = porProp.get(t.propietarioId) ?? { propietarioId: t.propietarioId, propietario: t.propietario,
      mails: lista.validos.join('; '), invalidos: lista.invalidos, deptos: [], facturas: [], aviso: null,
      enviado: (enviadoDe.get(mes, t.propietarioId) as { f: string | null }).f, comprobantes: [], sinComprobante: 0, nuevos: false, movs: [] };
    p.deptos.push(t.codigo);
    for (const x of t.pagos) {
      const f = x.factura;
      if (!x.anulado && f?.estado === 'aprobado' && f.ambiente === 'produccion') p.facturas.push({ id: f.id, cbte_tipo: f.cbte_tipo, punto_venta: f.punto_venta, numero: f.numero! });
      if (!x.anulado) p.movs.push({ id: x.id, codigo: t.codigo, fecha: x.fecha, adelanto: false, adjuntos: x.adjuntos.map((a) => a.id) });
    }
    for (const a of t.adelantos) p.movs.push({ id: a.id, codigo: t.codigo, fecha: a.fecha, adelanto: true, adjuntos: a.adjuntos.map((x) => x.id) });
    porProp.set(t.propietarioId, p);
  }
  const todos = [...porProp.values()].sort((a, b) => a.propietario.localeCompare(b.propietario, 'es'));
  const ultimoVinculo = db.prepare('SELECT max(vinculado_en) v FROM adjunto_movimiento WHERE movimiento_id IN (SELECT value FROM json_each(?))');
  for (const p of todos) {
    if (!p.facturas.length) p.aviso = 'Sin factura todavía';
    p.comprobantes = nombrarComprobantes(db, p.movs);
    p.sinComprobante = p.movs.filter((m) => !m.adjuntos.length).length;
    const v = (ultimoVinculo.get(JSON.stringify(p.movs.map((m) => m.id))) as { v: string | null }).v;
    p.nuevos = !!(p.enviado && v && Date.parse(v) > Date.parse(p.enviado));
  }
  // Un mail mal escrito deja afuera al propietario: mandarle solo a los otros escondería el error.
  const motivo = (p: (typeof todos)[number]) => p.invalidos.length
    ? `Mail inválido ("${p.invalidos[0]}"): corregilo en Propietarios → Datos para pagarle.`
    : !p.mails ? 'Sin mail: cargalo en Propietarios → Datos para pagarle.' : null;
  return {
    incluidos: todos.filter((p) => !motivo(p)).map(({ invalidos: _, movs: __, ...p }) => p),
    excluidos: todos.filter(motivo).map((p) => ({ propietarioId: p.propietarioId, propietario: p.propietario, motivo: motivo(p)! })),
  };
}

// El propietario del lote, o el motivo por el que no se le puede mandar.
export function aEnviarA(db: DatabaseSync, mes: string, propietarioId: number) {
  const lote = aEnviar(db, mes);
  const fuera = lote.excluidos.find((e) => e.propietarioId === propietarioId);
  if (fuera) throw new Error(fuera.motivo);
  const p = lote.incluidos.find((i) => i.propietarioId === propietarioId);
  if (!p) throw new Error(`Ese propietario no tiene liquidación en ${mes} (o es de Hornera).`);
  return p;
}

export const nombreHoja = (codigo: string, mes: string) => `${codigo} ${mesEnPalabras(mes)}.pdf`;
export const nombreFactura = (f: { cbte_tipo: number; punto_venta: number; numero: number }) =>
  `Factura ${LETRA_CBTE[f.cbte_tipo]} ${String(f.punto_venta).padStart(4, '0')}-${String(f.numero).padStart(8, '0')}.pdf`;

function texto(db: DatabaseSync) {
  const leer = (c: string) => (db.prepare('SELECT valor FROM configuracion WHERE clave = ?').get(`mail.${c}`) as { valor: string } | undefined)?.valor;
  return { asunto: leer('asunto') ?? POR_DEFECTO.asunto, cuerpo: leer('cuerpo') ?? POR_DEFECTO.cuerpo };
}

// Gmail acepta 25 MB por mail ya codificado (base64 suma un tercio): unos 18 MB de archivos.
export const MAX_ADJUNTOS_MAIL = 18 * 1024 * 1024;

export function armarMensaje(db: DatabaseSync, mes: string, p: AEnviar['incluidos'][number], attachments: Mensaje['attachments']): Mensaje {
  const peso = attachments.reduce((s, a) => s + a.content.length, 0);
  if (peso > MAX_ADJUNTOS_MAIL) {
    throw new Error(`Los adjuntos pesan ${(peso / 1048576).toFixed(1)} MB y Gmail no manda más de 25 MB por mail: mandale los comprobantes aparte.`);
  }
  const { asunto, cuerpo } = texto(db);
  // "Pérez, Ana" → "Ana"; una razón social va entera.
  const nombre = p.propietario.includes(',') ? p.propietario.split(',').slice(1).join(',').trim() : p.propietario;
  const hojas = p.deptos.length > 1 ? 'las liquidaciones' : 'la liquidación';
  const partes = [hojas, ...(p.facturas.length ? [p.facturas.length > 1 ? 'las facturas' : 'la factura'] : []),
    ...(p.comprobantes.length ? [p.comprobantes.length > 1 ? 'los comprobantes de transferencia' : 'el comprobante de transferencia'] : [])];
  const adjuntos = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}` : hojas;
  const llenar = (s: string) => s.replaceAll('{nombre}', nombre).replaceAll('{mes}', mesEnPalabras(mes)).replaceAll('{adjuntos}', adjuntos);
  return { to: listaDeMails(p.mails).validos, subject: llenar(asunto), text: llenar(cuerpo), attachments };
}

export function registrar(db: DatabaseSync, mes: string, propietarioId: number, m: Mensaje, error: string | null) {
  const fecha = sello();
  db.prepare('INSERT INTO envio_mail(propietario_id, mes, fecha, destinatarios, adjuntos, error) VALUES (?, ?, ?, ?, ?, ?)')
    .run(propietarioId, mes, fecha, m.to.join('; '), m.attachments.map((a) => a.filename).join('; '), error);
  return fecha;
}

// Error de Gmail → mensaje y si hay que cortar el lote (cuenta rechazada o sin conexión: el resto fallaría igual).
export function errorDeGmail(e: unknown): { mensaje: string; corta: boolean } {
  const code = (e as { code?: string }).code;
  const msg = e instanceof Error ? e.message : String(e);
  if ((e as { responseCode?: number }).responseCode === 421 || msg.includes('5.4.5')) {
    return { mensaje: `Gmail no deja mandar más mails por hoy (límite de la cuenta): seguí mañana desde acá (${msg}).`, corta: true };
  }
  if (code === 'EAUTH') return { mensaje: `Gmail rechazó la cuenta: revisá la contraseña de aplicación (${msg}).`, corta: true };
  if (code && ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED'].includes(code)) return { mensaje: `Sin conexión con Gmail: ${msg}`, corta: true };
  return { mensaje: msg, corta: false };
}

// ---- Cuenta y texto. La contraseña vive cifrada fuera de la base (Electron); acá nunca vuelve.
export function verCuenta(db: DatabaseSync, cuenta: AlmacenCuentaMail | undefined) {
  return { usuario: cuenta?.leer()?.usuario ?? null, ...texto(db), por_defecto: POR_DEFECTO };
}

export function guardarCuenta(db: DatabaseSync, cuenta: AlmacenCuentaMail | undefined, b: { usuario?: unknown; clave?: unknown; asunto?: unknown; cuerpo?: unknown }) {
  if (!cuenta) throw new Error('Esta instalación no puede guardar la cuenta de Gmail.');
  const usuario = String(b.usuario ?? '').trim().toLowerCase();
  if (!esMail(usuario)) throw new Error(`"${usuario}" no es un mail.`);
  const clave = b.clave == null || b.clave === '' ? cuenta.leer()?.clave : String(b.clave).replace(/\s+/g, '');
  if (!clave) throw new Error('Falta la contraseña de aplicación de Gmail.');
  if (!/^[a-z]{16}$/i.test(clave)) throw new Error('La contraseña de aplicación son 16 letras (Gmail la muestra en 4 grupos de 4).');
  for (const c of ['asunto', 'cuerpo'] as const) {
    if (b[c] === undefined) continue;
    const v = String(b[c] ?? '').trim();
    if (v) db.prepare('INSERT INTO configuracion(clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(`mail.${c}`, v);
    else db.prepare('DELETE FROM configuracion WHERE clave = ?').run(`mail.${c}`); // vacío = el texto por defecto
  }
  cuenta.guardar({ usuario, clave });
  return verCuenta(db, cuenta);
}
