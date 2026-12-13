// Importa el Excel de gastos varios ("Comprobantes Hornera": Fecha, Departamento, Descripción, Monto,
// Otro…) como movimientos del mes abierto. Reglas en plans/037-importar-gastos-varios.md.
import * as XLSX from 'xlsx';
import type { DatabaseSync } from 'node:sqlite';
import { anularMovimiento, crearMovimiento } from '../movimientos.ts';
import { CODIGOS_AJENOS, crearGastoAjeno } from '../gastosAjenos.ts';

export interface ReporteGastos {
  importados: number;
  repetidos: number;                    // ya estaban (reimportación)
  ajenos: number;                       // gastos ajenos guardados en Gastos personales (plan 047)
  anulados: number;                     // ajenos que una versión anterior había cargado a Hornera (plan 045)
  anteriores: number;                   // de meses anteriores al abierto: ya descontados por fuera
  cuenta: Record<string, number>;      // centavos del mes abierto por código (DEPTOS = todos los deptos), entren o no
  codigosDesconocidos: Record<string, number>; // entraron como gasto de la empresa
  avisos: string[];
}

const DIA = 86_400_000;
const fechaSerial = (serial: number) => new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * DIA).toISOString().slice(0, 10);
const ALIAS: Record<string, string> = { CASAEST: 'CASEST', 'LAU/CAY': 'CAY/LAU' };
const clave = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

// Lo que no cambia entre un gasto y otro: se arma una vez por importación (o por mensaje del bot de Telegram, plan 086).
export function contextoGastos(db: DatabaseSync) {
  const abiertos = new Set((db.prepare(`SELECT mes FROM periodo WHERE estado = 'abierto'`).all() as { mes: string }[]).map((p) => p.mes));
  return {
    abiertos,
    primero: [...abiertos].sort()[0] as string | undefined,
    deptos: new Set((db.prepare('SELECT codigo FROM depto').all() as { codigo: string }[]).map((d) => d.codigo)),
    // Antes del plan 045 los códigos ajenos entraban sin depto con "[CODIGO]" en el detalle; si sigue así, nadie lo tocó.
    ajenoViejo: db.prepare(`SELECT id FROM movimiento WHERE origen = ? AND estado = 'vigente' AND depto_id IS NULL AND detalle LIKE '[%'`),
    ajenoYaEsta: db.prepare('SELECT 1 FROM gasto_ajeno WHERE origen = ?'), // vigente o anulado: lo de la app manda
    yaEsta: db.prepare('SELECT 1 FROM movimiento WHERE origen = ?'), // vigente o anulado: un anulado no vuelve
    desdeTarjeta: db.prepare(`SELECT m.detalle FROM movimiento m JOIN periodo p ON p.id = m.periodo_id
      WHERE p.mes = ? AND m.estado = 'vigente' AND m.origen LIKE 'tarjeta:%' AND abs(-m.importe_ars - ?) <= 100
        AND EXISTS (SELECT 1 FROM consumo_tarjeta c WHERE c.movimiento_id = m.id) LIMIT 1`),
  };
}
export type ContextoGastos = ReturnType<typeof contextoGastos>;

export interface Gasto {
  fecha: string;        // YYYY-MM-DD
  codigo: string;       // depto, código ajeno, INT o lo que venga
  descripcion: string;
  monto: number;        // centavos, positivo
  otro?: string;        // columna "Otro" del Excel
  origen: string;       // identidad: no se carga dos veces
}

export interface CargaGasto {
  resultado: 'importado' | 'repetido' | 'ajeno' | 'anterior' | 'rechazado';
  movimientoId?: number;
  grupo?: string;          // para la cuenta por código del reporte (DEPTOS = todos los deptos)
  desconocido?: string;    // código que no es depto: entró como gasto de la empresa
  anulados: number;
  avisos: string[];        // sin el "Fila N:", lo pone quien llama
}

// Un gasto, con las reglas del Excel de gastos varios (plan 037): alias, ajenos, adelantos, repetidos, tarjeta.
export function cargarGasto(db: DatabaseSync, g: Gasto, ctx: ContextoGastos): CargaGasto {
  const c: CargaGasto = { resultado: 'rechazado', anulados: 0, avisos: [] };
  const anularViejo = () => {
    const m = ctx.ajenoViejo.get(g.origen) as { id: number } | undefined;
    if (!m) return;
    try { anularMovimiento(db, m.id); c.anulados++; } catch (e) { c.avisos.push(`no se pudo anular el gasto ya cargado (${(e as Error).message}).`); }
  };
  const mes = g.fecha.slice(0, 7); // ponytail: mes calendario; fecha_corte_gastos no se aplica (hoy no la usa nadie)
  const crudo = g.codigo.trim().toUpperCase().replace(/\s+/g, '');
  const codigo = ALIAS[crudo] ?? crudo;
  const { descripcion, monto } = g;
  if (ctx.primero && mes < ctx.primero) { c.resultado = 'anterior'; return c; }
  if (!ctx.abiertos.has(mes)) { c.avisos.push(`${g.fecha} no es de un mes abierto, no se importa.`); return c; }
  if (!monto || monto < 0) { c.avisos.push(`"${descripcion}" sin monto válido, no se importa.`); return c; }

  if (codigo === 'BBVA') { c.avisos.push(`"${descripcion}" tiene BBVA como depto (error de carga), no se importa.`); anularViejo(); return c; }
  const depto = ctx.deptos.has(codigo) ? codigo : null;
  c.grupo = depto ? 'DEPTOS' : codigo || '(vacío)';
  // Lo que no es de Hornera (personales, la casa, la Casa del Estudiante) va a Gastos personales.
  if (CODIGOS_AJENOS.includes(codigo)) {
    anularViejo();
    if (ctx.ajenoYaEsta.get(g.origen)) { c.resultado = 'repetido'; return c; }
    crearGastoAjeno(db, { fecha: g.fecha, codigo, descripcion: descripcion || null, importe: monto, origen: g.origen });
    c.resultado = 'ajeno';
    return c;
  }
  if (!depto && codigo !== 'INT') c.desconocido = codigo || '(vacío)';
  const adelanto = depto !== null && /adelanto|pre.?liquidaci/i.test(clave(descripcion));
  const tipo = adelanto ? 'pre_liquidacion' : 'gasto';
  const otro = g.otro ?? '';
  // "Otro" a veces trae el medio de pago (VISA, GAL CAY…) y a veces un id de mensaje: solo se suma lo corto.
  // Un código desconocido queda en el detalle para reasignarlo cuando se sepa qué es.
  const detalle = [depto || codigo === 'INT' ? '' : `[${codigo || 'sin depto'}]`, descripcion, otro.length <= 12 ? otro : '']
    .filter(Boolean).join(' · ') || null;

  if (ctx.yaEsta.get(g.origen)) { c.resultado = 'repetido'; return c; }
  // Conteo doble: el mismo importe ya se cargó desde un resumen de tarjeta. Entra igual (puede ser otro gasto) y se avisa.
  const deTarjeta = ctx.desdeTarjeta.get(mes, monto) as { detalle: string } | undefined;
  if (deTarjeta) c.avisos.push(`"${descripcion}" tiene el mismo importe que un gasto cargado desde la tarjeta (${deTarjeta.detalle}): si es el mismo, anular uno.`);
  // ponytail: una transacción por gasto (la de crearMovimiento); si algo corta a mitad, reimportar completa sin duplicar.
  c.movimientoId = crearMovimiento(db, {
    mes, fecha: g.fecha, depto, tipo, concepto: adelanto ? 'Adelanto' : 'Gastos varios', detalle,
    importe_ars: -monto, importe_usd: 0, cuenta_id: null, origen: g.origen,
  });
  c.resultado = 'importado';
  return c;
}

export function importarGastos(db: DatabaseSync, archivo: Buffer): ReporteGastos {
  const wb = XLSX.read(archivo);
  const filas = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: '' })
    // __rowNum__ (no enumerable) es el renglón real: sheet_to_json saltea los vacíos y el índice no sirve para los avisos.
    .map((f): Record<string, unknown> & { renglon: number } =>
      ({ ...Object.fromEntries(Object.entries(f).map(([k, v]) => [clave(k), v])), renglon: (f as { __rowNum__: number }).__rowNum__ + 1 }));
  if (!filas.length || !['fecha', 'departamento', 'descripcion', 'monto'].every((c) => c in filas[0])) {
    throw new Error('No es el Excel de gastos: la primera hoja tiene que tener Fecha, Departamento, Descripción y Monto.');
  }

  const ctx = contextoGastos(db);
  if (!ctx.abiertos.size) throw new Error('No hay un mes abierto para cargar los gastos.');
  const r: ReporteGastos = { importados: 0, repetidos: 0, ajenos: 0, anulados: 0, anteriores: 0, cuenta: {}, codigosDesconocidos: {}, avisos: [] };

  const vistas = new Map<string, number>(); // filas de un mismo mensaje: cada una con su número de aparición
  const texto = (v: unknown) => (v == null ? '' : String(v).trim());
  filas.forEach((f) => {
    const fila = f.renglon;
    if (typeof f.fecha !== 'number') {
      if (f.fecha !== '' || f.monto !== '') r.avisos.push(`Fila ${fila}: fecha inválida, no se importa.`);
      return;
    }
    const fecha = fechaSerial(f.fecha);
    // Identidad de la fila, no su contenido: corregir el depto o el monto (en la app o en el Excel) no la vuelve a importar.
    // Un mensaje puede traer varios gastos (las expensas de varios deptos): se distinguen por el orden dentro del mensaje.
    const k = ['gastos', texto(f['mensaje original']) || `${fecha} ${texto(f.hora)}`].join(':');
    const vez = (vistas.get(k) ?? 0) + 1;
    vistas.set(k, vez);
    const monto = Math.round(Number(f.monto) * 100);
    const c = cargarGasto(db, {
      fecha, codigo: texto(f.departamento), descripcion: texto(f.descripcion), monto,
      otro: texto(f.otro), origen: `${k}:${vez}`,
    }, ctx);
    r.anulados += c.anulados;
    r.avisos.push(...c.avisos.map((a) => `Fila ${fila}: ${a}`));
    if (c.resultado === 'anterior') r.anteriores++;
    if (c.resultado === 'repetido') r.repetidos++;
    if (c.resultado === 'ajeno') r.ajenos++;
    if (c.resultado === 'importado') r.importados++;
    if (c.grupo) r.cuenta[c.grupo] = (r.cuenta[c.grupo] ?? 0) + monto;
    if (c.desconocido) r.codigosDesconocidos[c.desconocido] = (r.codigosDesconocidos[c.desconocido] ?? 0) + 1;
  });
  return r;
}
