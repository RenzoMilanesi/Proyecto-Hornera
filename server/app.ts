// API HTTP. La usan la ventana de Electron y las terminales de la red (server/terminales.ts).
import express, { type NextFunction, type Request, type Response } from 'express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { importarExcel } from './importador/excel.ts';
import { importarGastos } from './importador/gastos.ts';
import { anularGastoAjeno, crearGastoAjeno, editarGastoAjeno, listarGastosAjenos } from './gastosAjenos.ts';
import * as tarjeta from './tarjeta.ts';
import { importarHoras } from './importador/limpieza.ts';
import * as limpieza from './limpieza.ts';
import { crearClienteStays, URL_STAYS, type Credenciales } from './stays/cliente.ts';
import { sincronizarMes } from './stays/sync.ts';
import { SQL_EN_PERIODO } from './periodo.ts';
import { compararConExcel, guardarTolerancia, leerTolerancia } from './liquidacion/comparar.ts';
import { auditar, conIa, listarAuditoria, nombrePc, pcActual } from './auditoria.ts';
import { actualizarCotizacion, type Fetch } from './cotizacion.ts';
import { anularMovimiento, crearMovimiento, editarMovimiento, listarMovimientos, transferir } from './movimientos.ts';
import { cerrarPeriodo, reabrirPeriodo } from './liquidacion/cierre.ts';
import { desmarcarSaldadoFuera, excelTransferencias, listarTransferencias, pagarLiquidacion, saldarFuera, saldarFueraHasta } from './liquidacion/pagos.ts';
import { hojaDepto } from './liquidacion/hoja.ts';
import { historial } from './liquidacion/historial.ts';
import { elasticidadDelMes, evolucion, resumenDelMes, resumenHornera } from './resumen.ts';
import { borrarEmisor, cargarCertificado, crearEmisor, editarEmisor, listarEmisores, probarEmisor, type AlmacenClaves } from './emisores.ts';
import { ErrorArca } from './arca.ts';
import { desvincular, importarMisComprobantes, listarMisComprobantes, vincular } from './misComprobantes.ts';
import { aFacturar, datosComprobante, detalleComprobante, emitir, ErrorRevisar, facturaVigente, listarComprobantes, notaCredito, propuesta } from './facturacion.ts';
import { datosDePago, datosFiscales, guardarDatosDePago, guardarDatosFiscales, guardarFiscalesDelExcel, padronDePropietario } from './propietarios.ts';
import { rutasBackup, type Sistema } from './backup.ts';
import { calcularAvisos } from './avisos.ts';
import { agregar, borrar, editar, ficha, guardarNotas, vencimientos } from './ficha.ts';
import { liquidacionDelMes, listarCuentas, listarDeptos, listarPeriodos, listarPropietarios, reservasDelMes } from './consultas.ts';
import { borrarConversacionIa, clienteAnthropic, configIa, conversacionesIa, conversacionIa, gastoIaMes, guardarConfigIa, preguntar, type AlmacenClaveIa, type ClienteIa } from './ia/asistente.ts';
import { autorizar, esLocal, hostSinPuerto, nombresDeEstaPc, rutasTerminales, soloLocal } from './terminales.ts';
import { sello } from './sello.ts';
import { confirmarPropuesta, descartarPropuesta, type AccionesMes } from './ia/propuestas.ts';
import { guardarAdjunto, leerAdjunto, MAX_ADJUNTO, purgarAdjuntos } from './adjuntos.ts';
import { arrancarBot, clienteTelegram, reintentar as reintentarTelegram, type Telegram } from './telegram.ts';
import { aEnviar, aEnviarA, armarMensaje, errorDeGmail, guardarCuenta, nombreFactura, nombreHoja, registrar, verCuenta, type Mailer } from './mails.ts';

// Dónde viven las credenciales de Stays. En Electron, cifradas con safeStorage
// (DPAPI de Windows) fuera de la base: no viajan en los backups.
export interface AlmacenCredenciales {
  leer(): Credenciales | null;
  guardar(c: Credenciales): void;
}

// PDF de la hoja de un depto. En Electron: ventana oculta + printToPDF (ver electron/main.ts).
export interface GeneradorPdf {
  generar(ruta: string): Promise<Buffer>;   // ruta de la app a imprimir, p. ej. "/?imprimir=1&mes=…"
  carpeta(mes: string): string;             // dónde se guardan los PDF del mes
  abrir(ruta: string): void;                // abre el archivo o la carpeta en Windows
}

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Variables operativas editables. 'centavos' = entero >= 0; 'pct' = fracción entre 0 y 1; 'pct<1' = desde 0 y
// menor a 1 (se resta de 1 y divide: un 100 % deja el cambio en 0); '?' = admite null.
type Regla = 'centavos' | 'centavos?' | 'noches' | 'pct' | 'pct<1';
const PARAMETROS: Record<string, Regla> = {
  usd_descuento_pct: 'pct<1', costo_hora_limpieza: 'centavos', servicio_limpieza: 'centavos', servicio_lavanderia: 'centavos',
  prestamo_blanqueria: 'centavos', gestion_operativa: 'centavos', mantenimiento: 'centavos', tarifa_base: 'centavos',
  adicional_huesped: 'centavos', noches_tramo_1: 'noches', cargo_tramo_1: 'centavos', noches_tramo_2: 'noches',
  cargo_tramo_2: 'centavos', cm_fee_usd: 'centavos',
};
const VARIABLES_DEPTO: Record<string, Regla> = {
  comision_pct: 'pct', tarifa_base_override: 'centavos?', adicional_huesped_override: 'centavos?', cm_fee_usd_override: 'centavos?',
};

// Solo los campos conocidos que vienen en el cuerpo; cualquier valor fuera de regla corta todo.
function validar(reglas: Record<string, Regla>, cuerpo: unknown) {
  const nuevos: Record<string, number | null> = {};
  for (const [campo, v] of Object.entries((cuerpo ?? {}) as Record<string, unknown>)) {
    const regla = reglas[campo];
    if (!regla) continue;
    const ok = v === null ? regla === 'centavos?'
      : typeof v === 'number' && (regla === 'pct' ? v >= 0 && v <= 1 : regla === 'pct<1' ? v >= 0 && v < 1
        : Number.isSafeInteger(v) && (regla === 'noches' ? v >= 1 : v >= 0));
    if (!ok) throw new Error(`Valor inválido en ${campo}`);
    nuevos[campo] = v as number | null;
  }
  if (!Object.keys(nuevos).length) throw new Error('No hay nada para guardar');
  return nuevos;
}

function actualizar(db: DatabaseSync, tabla: 'periodo' | 'depto', fila: Record<string, unknown>, nuevos: Record<string, number | null>) {
  const campos = Object.keys(nuevos);
  db.prepare(`UPDATE ${tabla} SET ${campos.map((c) => `${c} = :${c}`).join(', ')} WHERE id = :id`).run({ ...nuevos, id: fila.id as number });
  auditar(db, tabla, fila.id as number, 'modificacion', Object.fromEntries(campos.map((c) => [c, fila[c]])), nuevos);
  return nuevos;
}

// La clave de Stays solo viaja por https a Stays, o a un Stays de prueba en esta misma PC.
function urlStaysPermitida(url: string) {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' && (u.hostname === 'stays.net' || u.hostname.endsWith('.stays.net')))
      || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'));
  } catch {
    return false;
  }
}

// Solo pedidos dirigidos a esta PC: una página web con un dominio que resuelve a
// 127.0.0.1 o a la IP del servidor (DNS rebinding) manda su propio Host y queda afuera.
function hostPermitido(host: string) {
  const h = hostSinPuerto(host);
  return h === '127.0.0.1' || h === 'localhost' || nombresDeEstaPc().includes(h);
}

// Bot de gastos por Telegram (plan 086). El token vive cifrado fuera de la base (Electron: safeStorage), como la key de
// Anthropic; null = sin bot. `cliente` es para los tests.
export interface OpcionesTelegram {
  token: { leer(): string | null; guardar(token: string | null): void };
  cliente?: (token: string) => Telegram;
}

export function crearApp(db: DatabaseSync, version: string, opciones: { credenciales?: AlmacenCredenciales; urlStays?: string; pdf?: GeneradorPdf; fetchDolar?: Fetch; claves?: AlmacenClaves; fetchArca?: Fetch; desarrollo?: boolean; carpetaBackups?: string; sistema?: Sistema; claveIa?: AlmacenClaveIa; clienteIa?: ClienteIa; mail?: Mailer; telegram?: OpcionesTelegram } = {}) {
  const app = express();
  purgarAdjuntos(db);
  guardarFiscalesDelExcel(db);  // lo que el Excel trae de los propietarios sin datos fiscales, sin pedir Guardar
  const { credenciales, urlStays = URL_STAYS, pdf, fetchDolar = fetch, claves, fetchArca, desarrollo = false, carpetaBackups, sistema, claveIa, clienteIa, mail, telegram } = opciones;
  app.use((req, res, next) => {
    if (hostPermitido(req.headers.host ?? '')) return next();
    res.status(403).json({ error: 'Host no permitido' });
  });
  // Las escrituras solo desde la propia app: el navegador marca con Sec-Fetch-Site los
  // pedidos que salen de otro sitio (un formulario de una página web, por ejemplo).
  app.use((req, res, next) => {
    const sitio = req.headers['sec-fetch-site'];
    if (req.method === 'GET' || req.method === 'HEAD' || !sitio || sitio === 'same-origin' || sitio === 'none') return next();
    res.status(403).json({ error: 'Pedido de otro sitio' });
  });
  app.use(express.json());
  app.use('/api', autorizar(db));
  // Guardado desde el formulario que abrió "Editar" en una tarjeta del asistente (plan 068): la auditoría lo marca
  // "con IA" y, si salió bien, la propuesta queda editada.
  app.use('/api', (req, res, next) => {
    const propuesta = Number(req.headers['x-hornera-ia']);
    if (!propuesta || req.method === 'GET') return next();
    const pc = pcActual.getStore() ?? nombrePc(db);
    res.on('finish', () => {
      if (res.statusCode < 400) db.prepare(`UPDATE propuesta_ia SET estado = 'editada', resuelta_en = ? WHERE id = ? AND estado = 'pendiente'
        AND conversacion_id IN (SELECT id FROM conversacion_ia WHERE pc = ?)`).run(sello(), propuesta, pc); // solo una de esta PC
    });
    conIa.run(true, next);
  });
  rutasTerminales(app, db);
  if (carpetaBackups) rutasBackup(app, db, carpetaBackups, sistema);

  // local: la ventana es la de la PC servidor (ahí se ve "Terminales").
  app.get('/api/estado', (req, res) => {
    res.json({ version, local: esLocal(req) });
  });

  app.get('/api/propietarios', (_req, res) => { res.json(listarPropietarios(db)); });

  app.get('/api/deptos', (_req, res) => { res.json(listarDeptos(db)); });

  // El archivo viaja como application/octet-stream: no es un tipo "simple" de CORS,
  // así que una página web ajena no puede mandarlo sin preflight.
  app.post('/api/importar/excel', express.raw({ type: 'application/octet-stream', limit: '50mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Falta el archivo .xlsx' });
      return;
    }
    try {
      const r = importarExcel(db, req.body);
      guardarFiscalesDelExcel(db);
      const { avisos, ...resumen } = r;
      auditar(db, 'excel', null, 'importacion', null, { ...resumen, avisos: avisos.length });
      res.json(r);
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });

  app.post('/api/importar/gastos', express.raw({ type: 'application/octet-stream', limit: '50mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Falta el archivo .xlsx' });
      return;
    }
    intentar(res, () => {
      const r = importarGastos(db, req.body);
      auditar(db, 'gastos', null, 'importacion', null, { importados: r.importados, repetidos: r.repetidos, anteriores: r.anteriores, avisos: r.avisos.length });
      return r;
    });
  });

  // ---- Stays. La clave nunca vuelve al cliente.
  app.get('/api/stays', (_req, res) => {
    res.json({ usuario: credenciales?.leer()?.usuario ?? null });
  });

  // Solo en el servidor: la clave no viaja por la red local (HTTP sin cifrar).
  app.put('/api/stays/credenciales', soloLocal, (req, res) => {
    const { usuario, clave } = req.body ?? {};
    if (typeof usuario !== 'string' || !usuario.trim() || typeof clave !== 'string' || !clave) {
      res.status(400).json({ error: 'Faltan el usuario o la clave' });
      return;
    }
    if (!credenciales) {
      res.status(400).json({ error: 'Esta instalación no puede guardar credenciales' });
      return;
    }
    credenciales.guardar({ usuario: usuario.trim(), clave });
    res.json({ usuario: usuario.trim() });
  });

  // "Traer mes": la pantalla Stays y las tarjetas del asistente (plan 068).
  let sincronizando = false; // un "traer mes" por vez
  async function traerMes(mes: string, crear: string[]) {
    const creds = credenciales?.leer();
    if (!creds) throw new Error('Cargá primero el usuario y la clave de Stays');
    if (sincronizando) throw Object.assign(new Error('Ya se está trayendo un mes de Stays'), { status: 409 });
    sincronizando = true;
    try {
      // configuracion.stays.url permite apuntar a otra cuenta de Stays (o a un Stays de prueba).
      const url = (db.prepare(`SELECT valor FROM configuracion WHERE clave = 'stays.url'`).get() as { valor: string } | undefined)?.valor ?? urlStays;
      if (!urlStaysPermitida(url)) throw new Error(`URL de Stays no permitida: ${url} (tiene que ser https://….stays.net).`);
      const reporte = await sincronizarMes(db, crearClienteStays(creds, url), mes, crear);
      // El dólar viene con "traer mes"; si falla, Stays queda traído igual y se avisa.
      try {
        const { aviso } = await actualizarCotizacion(db, reporte.mes, false, fetchDolar);
        if (aviso) reporte.avisos.push(aviso);
      } catch (e) {
        reporte.avisos.push(`${mensaje(e)} Cargala a mano en Liquidación.`);
      }
      const { avisos, ...resumen } = reporte;
      // Un renglón por cada vez que se trae el mes, con el resumen; no uno por reserva (decisión 2026-10-21).
      auditar(db, 'stays', null, 'importacion', null, { ...resumen, avisos: avisos.length });
      return reporte;
    } finally {
      sincronizando = false;
    }
  }
  app.post('/api/stays/sincronizar', async (req, res) => {
    try {
      res.json(await traerMes(String(req.body?.mes ?? ''), Array.isArray(req.body?.crear) ? req.body.crear.map(String) : []));
    } catch (e) {
      res.status((e as { status?: number }).status ?? 400).json({ error: mensaje(e) });
    }
  });

  // Reservas de un período con lo que entra a la liquidación (pagos liquidables, neto de comisión).
  app.get('/api/reservas', (req, res) => { res.json(reservasDelMes(db, String(req.query.mes ?? ''))); });

  // Ajustes manuales de una reserva (pestañas 🖊 del Excel). "Traer mes" no los pisa.
  app.put('/api/reservas/:id', (req, res) => {
    const b = req.body ?? {};
    const importes = ['ajuste_ars', 'ajuste_usd', 'ajuste_comision_ars', 'ajuste_comision_usd'] as const;
    if (importes.some((k) => !Number.isInteger(b[k])) || ![0, 1].includes(b.excluida)
      || (b.observacion !== null && typeof b.observacion !== 'string')) {
      res.status(400).json({ error: 'Ajustes inválidos: importes en centavos enteros, excluida 0 o 1, observación texto o null' });
      return;
    }
    const id = Number(req.params.id);
    const antes = db.prepare(`SELECT ${importes.join(', ')}, observacion, excluida FROM reserva WHERE id = ?`).get(id);
    if (!antes) {
      res.status(404).json({ error: 'No existe la reserva' });
      return;
    }
    // Mes cerrado = congelado: su liquidación ya tomó estos ajustes; cambiarlos descuadraría el total.
    const cerrado = db.prepare(`
      SELECT p.mes FROM reserva r JOIN periodo p ON p.estado = 'cerrado'
        AND ${SQL_EN_PERIODO.replaceAll(':inicio', 'p.fecha_inicio').replaceAll(':cierre', 'p.fecha_cierre_reservas')}
      WHERE r.id = ? ORDER BY p.mes LIMIT 1`).get(id) as { mes: string } | undefined;
    if (cerrado) {
      res.status(400).json({ error: `La reserva es parte del mes cerrado ${cerrado.mes}: reabrilo para cambiar sus ajustes.` });
      return;
    }
    const despues = { ...Object.fromEntries(importes.map((k) => [k, b[k]])), observacion: b.observacion?.trim() || null, excluida: b.excluida };
    db.prepare(`UPDATE reserva SET ajuste_ars = :ajuste_ars, ajuste_usd = :ajuste_usd, ajuste_comision_ars = :ajuste_comision_ars,
      ajuste_comision_usd = :ajuste_comision_usd, observacion = :observacion, excluida = :excluida WHERE id = :id`).run({ ...despues, id });
    auditar(db, 'reserva', id, 'modificacion', antes, despues);
    res.json(despues);
  });

  // ---- Períodos y liquidación
  app.get('/api/periodos', (_req, res) => { res.json(listarPeriodos(db)); });

  // Volver a pedir la cotización a la API, aunque esté cargada a mano.
  app.post('/api/periodos/:mes/cotizacion/traer', async (req, res) => {
    try {
      res.json(await actualizarCotizacion(db, req.params.mes, true, fetchDolar));
    } catch (e) {
      res.status(/^No se pudo traer/.test(mensaje(e)) ? 502 : 400).json({ error: mensaje(e) });
    }
  });

  // Cotización del dólar cripto al cierre cargada a mano: "traer mes" ya no la pisa.
  function cotizacionManual(mes: string, cotizacion: unknown) {
    const p = db.prepare('SELECT id, estado, usd_cotizacion FROM periodo WHERE mes = ?').get(mes) as { id: number; estado: string; usd_cotizacion: number | null } | undefined;
    if (!p) throw Object.assign(new Error('No existe el período'), { status: 404 });
    if (p.estado !== 'abierto') throw new Error('El período está cerrado');
    if (typeof cotizacion !== 'number' || !(cotizacion > 0)) throw new Error('Cotización inválida');
    db.prepare(`UPDATE periodo SET usd_cotizacion = ?, usd_cotizacion_fuente = 'manual', usd_cotizacion_fecha = NULL, usd_cotizacion_provisoria = 0 WHERE id = ?`).run(cotizacion, p.id);
    auditar(db, 'periodo', p.id, 'modificacion', { usd_cotizacion: p.usd_cotizacion }, { usd_cotizacion: cotizacion });
    return { cotizacion };
  }
  app.put('/api/periodos/:mes/cotizacion', (req, res) => {
    try {
      res.json(cotizacionManual(req.params.mes, req.body?.cotizacion));
    } catch (e) {
      res.status((e as { status?: number }).status ?? 400).json({ error: mensaje(e) });
    }
  });

  // Variables operativas del mes (tarifas de limpieza, lavandería, etc.). "Traer mes" las copia al mes siguiente.
  app.get('/api/periodos/:mes/parametros', (req, res) => {
    const p = db.prepare(`SELECT estado, ${Object.keys(PARAMETROS).join(', ')} FROM periodo WHERE mes = ?`).get(req.params.mes);
    if (!p) { res.status(404).json({ error: 'No existe el período' }); return; }
    res.json(p);
  });
  app.put('/api/periodos/:mes/parametros', (req, res) => intentar(res, () => {
    const p = db.prepare(`SELECT id, estado, ${Object.keys(PARAMETROS).join(', ')} FROM periodo WHERE mes = ?`).get(req.params.mes) as any;
    if (!p) throw new Error('No existe el período');
    if (p.estado !== 'abierto') throw new Error('El período está cerrado');
    return actualizar(db, 'periodo', p, validar(PARAMETROS, req.body));
  }));
  // Comisión y tarifas propias de un depto (null en una tarifa = la del mes).
  app.put('/api/deptos/:id', (req, res) => intentar(res, () => {
    const d = db.prepare(`SELECT id, ${Object.keys(VARIABLES_DEPTO).join(', ')} FROM depto WHERE id = ?`).get(Number(req.params.id)) as any;
    if (!d) throw new Error('No existe el depto');
    return actualizar(db, 'depto', d, validar(VARIABLES_DEPTO, req.body));
  }));
  // Estado elegido a mano: queda marcado y "traer mes" ya no lo cambia según Stays.
  app.put('/api/deptos/:id/estado', (req, res) => intentar(res, () => {
    const d = db.prepare('SELECT id, estado, estado_manual FROM depto WHERE id = ?').get(Number(req.params.id)) as any;
    if (!d) throw new Error('No existe el depto');
    const estado = (req.body ?? {}).estado;
    if (estado !== 'activo' && estado !== 'inactivo') throw new Error('Estado de depto desconocido');
    db.prepare('UPDATE depto SET estado = ?, estado_manual = 1 WHERE id = ?').run(estado, d.id);
    auditar(db, 'depto', d.id, 'modificacion', { estado: d.estado, estado_manual: d.estado_manual }, { estado, estado_manual: 1 });
    return { estado };
  }));

  // ---- Ficha del depto y vencimientos (plan 049)
  app.get('/api/deptos/:id/ficha', (req, res) => intentar(res, () => ficha(db, Number(req.params.id))));
  app.put('/api/deptos/:id/notas', (req, res) => intentar(res, () => { guardarNotas(db, Number(req.params.id), req.body); return { ok: true }; }));
  app.post('/api/deptos/:id/ficha/:lista', (req, res) => intentar(res, () => ({ id: agregar(db, req.params.lista, Number(req.params.id), req.body) })));
  app.put('/api/ficha/:lista/:id', (req, res) => intentar(res, () => { editar(db, req.params.lista, Number(req.params.id), req.body); return { ok: true }; }));
  app.delete('/api/ficha/:lista/:id', (req, res) => intentar(res, () => { borrar(db, req.params.lista, Number(req.params.id)); return { ok: true }; }));
  app.get('/api/vencimientos', (req, res) => intentar(res, () => vencimientos(db, String(req.query.mes ?? ''))));
  app.get('/api/avisos', (req, res) => intentar(res, () => calcularAvisos(db, { pc: pcActual.getStore() ?? nombrePc(db), local: esLocal(req), desarrollo })));

  app.get('/api/liquidacion', (req, res) => intentar(res, () => liquidacionDelMes(db, String(req.query.mes ?? ''))));

  app.get('/api/auditoria', (req, res) => intentar(res, () => listarAuditoria(db, String(req.query.mes ?? ''))));

  app.get('/api/resumen', (req, res) => intentar(res, () => {
    const mes = String(req.query.mes ?? '');
    return { ...resumenDelMes(db, mes), elasticidad: elasticidadDelMes(db, mes) };
  }));
  app.get('/api/resumen/evolucion', (_req, res) => { res.json(evolucion(db)); });
  app.get('/api/resumen/hornera', (req, res) => intentar(res, () => resumenHornera(db, String(req.query.mes ?? ''))));

  app.post('/api/liquidacion/comparar', express.raw({ type: 'application/octet-stream', limit: '50mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Falta el archivo .xlsx' });
      return;
    }
    try {
      res.json(compararConExcel(db, String(req.query.mes ?? ''), req.body));
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });
  app.get('/api/liquidacion/comparar/tolerancia', (_req, res) => { res.json({ pct: leerTolerancia(db) }); });
  app.put('/api/liquidacion/comparar/tolerancia', (req, res) => intentar(res, () => guardarTolerancia(db, req.body?.pct)));

  // ---- Movimientos (reemplaza CORRIENTE). Los errores de validación vuelven como 400.
  const intentar = (res: Response, fn: () => unknown) => {
    try {
      res.json(fn() ?? { ok: true });
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  };
  // ---- Asistente con IA (plan 061). La key solo se carga y se ve (los últimos 4) en la PC servidor.
  app.get('/api/ia/clave', soloLocal, (_req, res) => {
    const clave = claveIa?.leer();
    res.json({ final: clave ? clave.slice(-4) : null });
  });
  app.put('/api/ia/clave', soloLocal, (req, res) => intentar(res, () => {
    const clave = typeof req.body?.clave === 'string' ? req.body.clave.trim() : '';
    if (!clave.startsWith('sk-ant-')) throw new Error('Eso no parece una API key de Anthropic (empieza con sk-ant-)');
    if (!claveIa) throw new Error('Esta instalación no puede guardar la key');
    claveIa.guardar(clave);
    return { final: clave.slice(-4) };
  }));
  app.get('/api/ia/configuracion', (_req, res) => { res.json(configIa(db)); });
  app.get('/api/ia/gasto', (_req, res) => { res.json(gastoIaMes(db)); });
  app.put('/api/ia/configuracion', soloLocal, (req, res) => intentar(res, () => guardarConfigIa(db, req.body)));
  // Preguntar y el historial, también desde las terminales: cada PC ve solo sus conversaciones (la PC, como en la auditoría).
  const pcIa = () => pcActual.getStore() ?? nombrePc(db);
  const clienteActual = () => { const k = claveIa?.leer(); return clienteIa ?? (k ? clienteAnthropic(k) : null); };
  // ponytail: "disponible" solo mira la key; sin internet o sin saldo se entera al preguntar (mensajeIa lo explica).
  app.get('/api/ia/estado', (_req, res) => {
    res.json(clienteActual() ? { disponible: true } : { disponible: false, motivo: 'Falta cargar la API key de Anthropic: se carga en la PC servidor, en Herramientas → Asistente.' });
  });
  const enCurso = new Set<number>(); // conversaciones con una pregunta corriendo
  app.post('/api/ia/preguntar', async (req, res) => {
    const b = req.body ?? {};
    const id = b.conversacion_id == null ? null : Number(b.conversacion_id);
    if (id != null && enCurso.has(id)) { res.status(409).json({ error: 'Esperá la respuesta anterior de esta conversación.' }); return; }
    const cliente = clienteActual();
    if (!cliente) { res.status(400).json({ error: 'Falta cargar la API key de Anthropic.' }); return; }
    if (id != null) enCurso.add(id);
    try {
      res.json(await preguntar(db, cliente, pcIa(), { conversacion_id: id, pregunta: b.pregunta, pantalla: String(b.pantalla ?? ''), mes: String(b.mes ?? ''),
        esfuerzo: b.esfuerzo == null ? undefined : String(b.esfuerzo), adjuntos: Array.isArray(b.adjuntos) ? b.adjuntos.map(Number) : [] }));
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    } finally {
      if (id != null) enCurso.delete(id);
    }
  });
  // Tarjetas del asistente (plan 068): lo que guarda es esto, con la marca "con IA" en la auditoría.
  const accionesMes: AccionesMes = {
    traerStays: (mes) => traerMes(mes, []),
    cotizacion: (mes, valor) => (valor == null ? actualizarCotizacion(db, mes, true, fetchDolar) : Promise.resolve(cotizacionManual(mes, valor))),
  };
  app.post('/api/ia/propuestas/:id/confirmar', async (req, res) => {
    try {
      res.json(await conIa.run(true, () => confirmarPropuesta(db, pcIa(), Number(req.params.id), accionesMes)));
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });
  app.post('/api/ia/propuestas/:id/descartar', (req, res) => intentar(res, () => descartarPropuesta(db, pcIa(), Number(req.params.id))));
  app.get('/api/ia/conversaciones',(_req, res) => { res.json(conversacionesIa(db, pcIa())); });
  app.get('/api/ia/conversaciones/:id', (req, res) => intentar(res, () => conversacionIa(db, pcIa(), Number(req.params.id))));
  app.delete('/api/ia/conversaciones/:id', (req, res) => intentar(res, () => borrarConversacionIa(db, pcIa(), Number(req.params.id))));

  app.get('/api/movimientos', (req, res) => { res.json(listarMovimientos(db, String(req.query.mes ?? ''))); });
  // El origen lo pone solo el importador de gastos.
  app.post('/api/movimientos', (req, res) => intentar(res, () => ({ id: crearMovimiento(db, { ...req.body, origen: null }) })));
  app.put('/api/movimientos/:id', (req, res) => intentar(res, () => editarMovimiento(db, Number(req.params.id), req.body ?? {})));
  // Anular un pago facturado no toca la factura: se devuelve para que la UI ofrezca la nota de crédito (plan 031).
  // Comprobantes de los movimientos (plan 068): se suben sueltos y se vinculan con adjunto_id al guardar el movimiento.
  app.post('/api/adjuntos', express.raw({ type: 'application/octet-stream', limit: MAX_ADJUNTO }), (req, res) =>
    intentar(res, () => ({ id: guardarAdjunto(db, req.query.nombre, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)) })));
  app.get('/api/adjuntos/:id', (req, res) => {
    try {
      const a = leerAdjunto(db, Number(req.params.id));
      res.type(a.tipo).setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.nombre)}`);
      res.setHeader('X-Content-Type-Options', 'nosniff'); // que el navegador no lo lea como otra cosa
      res.send(Buffer.from(a.datos));
    } catch (e) {
      res.status(404).json({ error: mensaje(e) });
    }
  });
  app.post('/api/movimientos/:id/anular', (req, res) => intentar(res, () => {
    anularMovimiento(db, Number(req.params.id));
    return { ok: true, facturaVigente: facturaVigente(db, Number(req.params.id)) };
  }));
  // Gastos ajenos (plan 047): el origen lo pone solo el importador de gastos.
  app.get('/api/gastos-ajenos', (req, res) => { res.json(listarGastosAjenos(db, String(req.query.mes ?? ''))); });
  app.post('/api/gastos-ajenos', (req, res) => intentar(res, () => ({ id: crearGastoAjeno(db, { ...req.body, origen: null }) })));
  app.put('/api/gastos-ajenos/:id', (req, res) => intentar(res, () => editarGastoAjeno(db, Number(req.params.id), req.body ?? {})));
  app.post('/api/gastos-ajenos/:id/anular', (req, res) => intentar(res, () => { anularGastoAjeno(db, Number(req.params.id)); return { ok: true }; }));

  // Resúmenes de tarjeta (control de gastos, sin conteo doble).
  app.post('/api/tarjeta/importar', express.raw({ type: 'application/octet-stream', limit: '20mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) { res.status(400).json({ error: 'Falta el PDF del resumen.' }); return; }
    try {
      res.json(await tarjeta.importarResumen(db, new Uint8Array(req.body)));
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });
  app.get('/api/tarjeta', (_req, res) => { res.json(tarjeta.listarResumenes(db)); });
  app.get('/api/tarjeta/:id', (req, res) => intentar(res, () => tarjeta.verResumen(db, Number(req.params.id))));
  app.post('/api/tarjeta/:id/cruzar', (req, res) => intentar(res, () => {
    const vinculados = tarjeta.cruzar(db, Number(req.params.id));
    if (vinculados) auditar(db, 'tarjeta', Number(req.params.id), 'modificacion', null, { accion: 'cruzar', vinculados });
    return { vinculados };
  }));
  app.post('/api/tarjeta/vincular', (req, res) => intentar(res, () => tarjeta.vincular(db, req.body?.consumos, req.body ?? {})));
  app.post('/api/tarjeta/ignorar', (req, res) => intentar(res, () => tarjeta.ignorar(db, req.body?.consumos, req.body?.motivo)));
  app.post('/api/tarjeta/desvincular', (req, res) => intentar(res, () => tarjeta.desvincular(db, req.body?.consumos)));
  app.post('/api/tarjeta/cargar', (req, res) => intentar(res, () => ({ id: tarjeta.cargar(db, req.body ?? {}) })));

  // Limpieza (plan 057): horas del Form, liquidaciones a la coordinadora y reglas del plus.
  app.post('/api/importar/limpieza', express.raw({ type: 'application/octet-stream', limit: '50mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Falta el archivo .xlsx' });
      return;
    }
    intentar(res, () => importarHoras(db, req.body));
  });
  app.get('/api/limpieza/liquidaciones', (_req, res) => { res.json(limpieza.listarLiquidaciones(db)); });
  app.get('/api/limpieza/liquidaciones/:id', (req, res) => intentar(res, () => limpieza.verLiquidacion(db, Number(req.params.id))));
  app.post('/api/limpieza/liquidaciones', (req, res) => intentar(res, () => ({ id: limpieza.crearLiquidacion(db, req.body ?? {}) })));
  app.put('/api/limpieza/liquidaciones/:id', (req, res) => intentar(res, () => limpieza.editarLiquidacion(db, Number(req.params.id), req.body ?? {})));
  app.post('/api/limpieza/liquidaciones/:id/pagar', (req, res) => intentar(res, () => limpieza.pagarLiquidacion(db, Number(req.params.id), req.body ?? {})));
  app.get('/api/limpieza/horas', (req, res) => intentar(res, () => limpieza.horas(db, String(req.query.desde ?? ''), String(req.query.hasta ?? ''))));
  app.get('/api/limpieza/plus', (_req, res) => { res.json(limpieza.leerPlus(db)); });
  app.put('/api/limpieza/plus', (req, res) => intentar(res, () => limpieza.guardarPlus(db, req.body)));
  app.post('/api/transferencias', (req, res) => intentar(res, () => ({ id: transferir(db, req.body ?? {}) })));
  app.get('/api/conceptos', (_req, res) => {
    res.json(db.prepare('SELECT id, nombre FROM concepto WHERE activo = 1 ORDER BY nombre').all());
  });

  // ---- Cuentas y medios de pago de Stays
  app.get('/api/cuentas', (_req, res) => { res.json(listarCuentas(db)); });
  app.post('/api/cuentas', (req, res) => intentar(res, () => {
    const { nombre, moneda } = req.body ?? {};
    if (typeof nombre !== 'string' || !nombre.trim() || (moneda !== 'ARS' && moneda !== 'USD')) throw new Error('Faltan el nombre o la moneda (ARS o USD).');
    if (db.prepare('SELECT 1 FROM cuenta WHERE lower(nombre) = lower(?)').get(nombre.trim())) throw new Error(`Ya existe la cuenta ${nombre.trim()}.`);
    const id = Number(db.prepare('INSERT INTO cuenta(nombre, moneda) VALUES (?, ?)').run(nombre.trim(), moneda).lastInsertRowid);
    auditar(db, 'cuenta', id, 'alta', null, { nombre: nombre.trim(), moneda });
    return { id };
  }));
  // La moneda no se cambia: los movimientos ya cargados quedarían en la moneda equivocada.
  app.put('/api/cuentas/:id', (req, res) => intentar(res, () => {
    const { nombre, activo } = req.body ?? {};
    const id = Number(req.params.id);
    const antes = db.prepare('SELECT nombre, activo FROM cuenta WHERE id = ?').get(id);
    if (!antes) throw new Error('No existe la cuenta.');
    if (typeof nombre !== 'string' || !nombre.trim() || ![0, 1].includes(activo)) throw new Error('Faltan el nombre o si está activa.');
    if (db.prepare('SELECT 1 FROM cuenta WHERE lower(nombre) = lower(?) AND id <> ?').get(nombre.trim(), id)) throw new Error(`Ya existe la cuenta ${nombre.trim()}.`);
    db.prepare('UPDATE cuenta SET nombre = ?, activo = ? WHERE id = ?').run(nombre.trim(), activo, id);
    auditar(db, 'cuenta', id, 'modificacion', antes, { nombre: nombre.trim(), activo });
  }));
  app.get('/api/medios-pago', (_req, res) => {
    res.json(db.prepare(`
      SELECT mp.id, mp.nombre, mp.tipo_stays, mp.moneda, mp.descuenta_comision, mp.comision_pct, mp.cuenta_id, mp.activo,
             (SELECT count(*) FROM pago p WHERE p.medio_pago_id = mp.id) AS pagos
      FROM medio_pago mp ORDER BY mp.activo DESC, mp.nombre`).all());
  });
  // Asociar un medio de pago de Stays a una cuenta (y corregir su moneda, si descuenta comisión y el % estimado).
  app.put('/api/medios-pago/:id', (req, res) => intentar(res, () => {
    const { cuenta_id, moneda, descuenta_comision, comision_pct } = req.body ?? {};
    const id = Number(req.params.id);
    const antes = db.prepare('SELECT cuenta_id, moneda, descuenta_comision, comision_pct FROM medio_pago WHERE id = ?').get(id) as { comision_pct: number } | undefined;
    if (!antes) throw new Error('No existe el medio de pago.');
    if ((moneda !== 'ARS' && moneda !== 'USD') || ![0, 1].includes(descuenta_comision)) throw new Error('Moneda (ARS o USD) o comisión inválidas.');
    const pct = comision_pct ?? antes.comision_pct;
    if (typeof pct !== 'number' || !(pct >= 0 && pct <= 0.5)) throw new Error('El % de comisión va de 0 a 50 %.');
    if (cuenta_id != null) {
      const c = db.prepare('SELECT nombre, moneda FROM cuenta WHERE id = ?').get(cuenta_id) as { nombre: string; moneda: string } | undefined;
      if (!c) throw new Error('No existe la cuenta.');
      if (c.moneda !== moneda) throw new Error(`La cuenta ${c.nombre} es en ${c.moneda} y el medio de pago en ${moneda}.`);
    }
    db.prepare('UPDATE medio_pago SET cuenta_id = ?, moneda = ?, descuenta_comision = ?, comision_pct = ? WHERE id = ?').run(cuenta_id ?? null, moneda, descuenta_comision, pct, id);
    auditar(db, 'medio_pago', id, 'modificacion', antes, { cuenta_id: cuenta_id ?? null, moneda, descuenta_comision, comision_pct: pct });
  }));

  // ---- Cierre del mes, transferencias y PDF
  app.post('/api/periodos/:mes/cerrar', (req, res) => intentar(res, () => cerrarPeriodo(db, req.params.mes)));
  app.post('/api/periodos/:mes/reabrir', (req, res) => intentar(res, () => reabrirPeriodo(db, req.params.mes)));
  app.get('/api/transferencias', (req, res) => { res.json(listarTransferencias(db, String(req.query.mes ?? ''))); });
  app.post('/api/liquidaciones/:id/pagar', (req, res) => intentar(res, () => ({ id: pagarLiquidacion(db, Number(req.params.id), req.body ?? {}) })));
  app.post('/api/liquidaciones/:id/saldado-fuera', (req, res) => intentar(res, () => saldarFuera(db, Number(req.params.id), req.body ?? {})));
  app.delete('/api/liquidaciones/:id/saldado-fuera', (req, res) => intentar(res, () => desmarcarSaldadoFuera(db, Number(req.params.id))));
  app.post('/api/transferencias/saldado-fuera', (req, res) => intentar(res, () => ({ marcadas: saldarFueraHasta(db, String(req.body?.hasta ?? ''), req.body ?? {}) })));
  app.get('/api/historial', (req, res) => intentar(res, () => historial(db,
    { deptoId: Number(req.query.depto) || undefined, propietarioId: Number(req.query.propietario) || undefined }, req.query.anulados === '1')));
  app.get('/api/transferencias/excel', (req, res) => {
    const mes = String(req.query.mes ?? '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="transferencias-${mes}.xlsx"`);
    res.send(excelTransferencias(db, mes));
  });
  app.get('/api/hoja', (req, res) => intentar(res, () => hojaDepto(db, String(req.query.mes ?? ''), String(req.query.depto ?? ''))));

  // Genera los PDF (uno o todos los deptos del mes), los guarda en la carpeta del mes y la abre.
  app.post('/api/liquidacion/pdf', async (req, res) => {
    const { mes, depto } = req.body ?? {};
    if (!pdf) { res.status(400).json({ error: 'Esta instalación no genera PDF' }); return; }
    try {
      const deptos = depto ? [String(depto)] : (db.prepare(`
        SELECT d.codigo FROM liquidacion l JOIN periodo p ON p.id = l.periodo_id JOIN depto d ON d.id = l.depto_id
        WHERE p.mes = ? ORDER BY d.codigo`).all(String(mes)) as { codigo: string }[]).map((x) => x.codigo);
      if (!deptos.length) throw new Error(`${mes} no tiene liquidaciones cerradas: cerrá el mes o elegí un depto.`);
      for (const codigo of deptos) hojaDepto(db, String(mes), codigo); // valida antes de abrir ventanas
      // configuracion.pdf.carpeta permite guardarlos en otra carpeta (Drive, por ejemplo), una subcarpeta por mes.
      const base = (db.prepare(`SELECT valor FROM configuracion WHERE clave = 'pdf.carpeta'`).get() as { valor: string } | undefined)?.valor;
      const carpeta = base ? join(base, String(mes)) : pdf.carpeta(String(mes));
      mkdirSync(carpeta, { recursive: true });
      const archivos: string[] = [];
      for (const codigo of deptos) {
        const ruta = join(carpeta, `${codigo}.pdf`);
        writeFileSync(ruta, await pdf.generar(`/?imprimir=1&mes=${encodeURIComponent(String(mes))}&depto=${encodeURIComponent(codigo)}`));
        archivos.push(ruta);
      }
      if (esLocal(req)) pdf.abrir(archivos.length === 1 ? archivos[0] : carpeta); // desde una terminal se abriría en el servidor
      res.json({ carpeta, archivos, en_servidor: !esLocal(req) });
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });

  // ---- Emisores de las facturas de honorarios (plan 031)
  app.get('/api/emisores', (_req, res) => { res.json(listarEmisores(db, claves)); });
  app.post('/api/emisores', (req, res) => intentar(res, () => crearEmisor(db, req.body)));
  app.put('/api/emisores/:id', (req, res) => intentar(res, () => editarEmisor(db, Number(req.params.id), req.body)));
  app.delete('/api/emisores/:id', (req, res) => intentar(res, () => borrarEmisor(db, Number(req.params.id))));
  // La clave privada viaja solo dentro de la PC servidor, como la clave de Stays.
  app.post('/api/emisores/:id/certificado', soloLocal, (req, res) => intentar(res, () => cargarCertificado(db, claves, Number(req.params.id), req.body)));
  app.post('/api/emisores/:id/probar', async (req, res) => {
    try {
      res.json(await probarEmisor(db, claves, Number(req.params.id), fetchArca));
    } catch (e) {
      res.status(e instanceof ErrorArca && e.tipo === 'red' ? 502 : 400).json({ error: mensaje(e) });
    }
  });

  // ---- Datos fiscales del propietario (receptor de las facturas, plan 031)
  app.get('/api/propietarios/:id/pago', (req, res) => intentar(res, () => datosDePago(db, Number(req.params.id))));
  app.put('/api/propietarios/:id/pago', (req, res) => intentar(res, () => guardarDatosDePago(db, Number(req.params.id), req.body)));
  app.get('/api/propietarios/:id/fiscal', (req, res) => intentar(res, () => datosFiscales(db, Number(req.params.id))));
  app.put('/api/propietarios/:id/fiscal', (req, res) => intentar(res, () => guardarDatosFiscales(db, Number(req.params.id), req.body)));
  app.post('/api/propietarios/:id/padron', async (req, res) => {
    try {
      res.json(await padronDePropietario(db, claves, Number(req.params.id), req.body, fetchArca));
    } catch (e) {
      res.status(e instanceof ErrorArca && e.tipo === 'red' ? 502 : 400).json({ error: mensaje(e) });
    }
  });

  // ---- Factura de los honorarios de un pago de liquidación (plan 031, etapa 5). El pago ya está registrado:
  // si ARCA falla, el intento queda rechazado y se reintenta desde Transferencias.
  app.get('/api/pagos/:id/factura', (req, res) => intentar(res, () => propuesta(db, Number(req.params.id), req.query.emisor ? Number(req.query.emisor) : null)));
  const conArca = async (res: Response, fn: () => Promise<unknown>) => {
    try {
      res.json(await fn());
    } catch (e) {
      if (e instanceof ErrorRevisar) return void res.status(409).json({ error: e.message, revisar: e.numero });
      res.status(e instanceof ErrorArca && e.tipo === 'red' ? 502 : 400).json({ error: mensaje(e) });
    }
  };
  app.post('/api/pagos/:id/factura', (req, res) => conArca(res, () => emitir(db, claves, Number(req.params.id), req.body, fetchArca)));
  // Facturar en lote (plan 082): qué pagos del mes entran; la UI los emite de a uno con la ruta de arriba.
  app.get('/api/facturas/a-facturar', (req, res) => intentar(res, () => aFacturar(db, String(req.query.mes ?? ''), Number(req.query.emisor))));
  // Pantalla Comprobantes: los de homologación solo con la app sin instalar.
  // Lo emitido en ARCA por cualquier medio: CSV de Mis Comprobantes (plan 036). Texto aparte: un año pasa el límite del JSON.
  app.post('/api/emisores/:id/mis-comprobantes', express.text({ type: 'text/csv', limit: '20mb' }), (req, res) =>
    intentar(res, () => importarMisComprobantes(db, Number(req.params.id), String(req.query.nombre ?? ''), typeof req.body === 'string' ? req.body : '')));
  app.get('/api/mis-comprobantes', (req, res) => intentar(res, () => listarMisComprobantes(db, String(req.query.mes ?? ''))));
  app.post('/api/mis-comprobantes/:id/vincular', (req, res) => intentar(res, () => vincular(db, Number(req.params.id), req.body)));
  // ---- Bot de gastos por Telegram (plan 086). Corre en la PC servidor (la única que crea la API); el token se carga ahí.
  const nuevoTelegram = (t: string) => telegram?.cliente?.(t) ?? clienteTelegram(t);
  let bot: ReturnType<typeof arrancarBot> | null = null;
  let nombreBot: string | null = null;
  const depsBot = (t: string) => ({ tg: nuevoTelegram(t), ia: clienteActual });
  const reiniciarBot = async () => {
    await bot?.detener();
    bot = null;
    const t = telegram?.token.leer();
    if (!t) { nombreBot = null; return; }
    bot = arrancarBot(db, depsBot(t));
    nombreBot = await nuevoTelegram(t).yo().catch(() => null); // sin internet al arrancar: el bucle reintenta solo
  };
  void reiniciarBot();
  app.get('/api/telegram', (_req, res) => {
    const ultimo = db.prepare('SELECT max(creado_en) AS f FROM mensaje_telegram').get() as { f: string | null };
    res.json({ configurado: Boolean(telegram?.token.leer()), bot: nombreBot, ...(bot?.estado() ?? { estado: 'detenido', error: null }),
      ultimo_mensaje: ultimo.f, ia: Boolean(clienteActual()) });
  });
  app.put('/api/telegram/token', soloLocal, async (req, res) => {
    try {
      const t = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      if (!/^\d+:[\w-]{30,}$/.test(t)) throw new Error('Eso no parece el token de un bot de Telegram (lo da @BotFather: números, dos puntos y letras).');
      if (!telegram) throw new Error('Esta instalación no puede guardar el token.');
      const nombre = await nuevoTelegram(t).yo(); // si Telegram no lo reconoce, no se guarda
      telegram.token.guardar(t);
      auditar(db, 'telegram', null, 'modificacion', null, { bot: nombre });
      await reiniciarBot();
      res.json({ bot: nombre });
    } catch (e) { res.status(400).json({ error: mensaje(e) }); }
  });
  app.delete('/api/telegram/token', soloLocal, async (_req, res) => {
    telegram?.token.guardar(null);
    auditar(db, 'telegram', null, 'modificacion', { bot: nombreBot }, { bot: null });
    await reiniciarBot();
    res.json({ ok: true });
  });
  app.get('/api/telegram/contactos', (_req, res) => {
    res.json(db.prepare(`SELECT c.id, c.nombre, c.estado, c.creado_en, (SELECT max(creado_en) FROM mensaje_telegram m WHERE m.contacto_id = c.id) AS ultimo_mensaje
      FROM contacto_telegram c ORDER BY c.estado = 'pendiente' DESC, c.nombre`).all());
  });
  app.put('/api/telegram/contactos/:id', (req, res) => intentar(res, () => {
    const estado = req.body?.estado;
    if (!['autorizado', 'bloqueado', 'pendiente'].includes(estado)) throw new Error('Estado desconocido.');
    const antes = db.prepare('SELECT nombre, estado FROM contacto_telegram WHERE id = ?').get(Number(req.params.id)) as { nombre: string; estado: string } | undefined;
    if (!antes) throw new Error('No existe el contacto.');
    db.prepare('UPDATE contacto_telegram SET estado = ? WHERE id = ?').run(estado, Number(req.params.id));
    auditar(db, 'contacto_telegram', Number(req.params.id), 'modificacion', { estado: antes.estado }, { estado });
  }));
  // Los del mes (por la fecha de llegada), con lo que se cargó: los gastos llevan origen telegram:<chat>:<mensaje>:<n>.
  app.get('/api/telegram/mensajes', (req, res) => intentar(res, () => {
    const mes = String(req.query.mes ?? '');
    if (!/^\d{4}-\d{2}$/.test(mes)) throw new Error('Mes inválido.');
    return db.prepare(`SELECT m.id, m.creado_en, c.nombre AS contacto, m.texto, m.estado, m.respuesta, m.error, m.adjunto_id, m.costo_usd,
        (SELECT json_group_array(json_object('id', v.id, 'estado', v.estado)) FROM movimiento v
          WHERE v.origen LIKE 'telegram:' || m.chat_id || ':' || m.message_id || ':%') AS movimientos
      FROM mensaje_telegram m JOIN contacto_telegram c ON c.id = m.contacto_id
      WHERE substr(m.creado_en, 1, 7) = ? ORDER BY m.id DESC`).all(mes)
      .map((m) => ({ ...m, movimientos: JSON.parse(String(m.movimientos)) }));
  }));
  const reintentando = new Set<number>(); // dos a la vez le contestarían dos veces al chico
  app.post('/api/telegram/mensajes/:id/reintentar', async (req, res) => {
    const id = Number(req.params.id);
    try {
      const t = telegram?.token.leer();
      if (!t) throw new Error('Falta configurar el bot de Telegram.');
      if (reintentando.has(id)) throw new Error('Ese mensaje ya se está reintentando.');
      reintentando.add(id);
      try { res.json(await reintentarTelegram(db, id, depsBot(t))); } finally { reintentando.delete(id); }
    } catch (e) { res.status(400).json({ error: mensaje(e) }); }
  });

  // ---- Mails a los propietarios (plan 084). La cuenta se carga solo en la PC servidor; mandar, desde cualquiera (sale del servidor).
  app.get('/api/mails/cuenta', (_req, res) => intentar(res, () => verCuenta(db, mail?.cuenta)));
  app.put('/api/mails/cuenta', soloLocal, (req, res) => intentar(res, () => guardarCuenta(db, mail?.cuenta, req.body ?? {})));
  app.get('/api/mails/a-enviar', (req, res) => intentar(res, () => aEnviar(db, String(req.query.mes ?? ''))));
  const cuentaMail = () => {
    if (!mail) throw new Error('Esta instalación no manda mails.');
    const c = mail.cuenta.leer();
    if (!c) throw new Error('Falta cargar la cuenta de Gmail: se carga en la PC servidor, desde Transferencias → Enviar por mail.');
    return c;
  };
  app.post('/api/mails/probar', soloLocal, async (_req, res) => {
    try {
      const c = cuentaMail();
      await mail!.enviar(c, { to: [c.usuario], subject: 'Prueba de Hornera', text: 'Si te llegó este mail, Hornera ya puede mandar las liquidaciones.', attachments: [] });
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: errorDeGmail(e).mensaje });
    }
  });
  // Uno por vez: el lote los manda en secuencia. 502 = cortar el lote (cuenta rechazada o sin conexión).
  app.post('/api/mails/enviar', async (req, res) => {
    let enviado: { mes: string; id: number; m: ReturnType<typeof armarMensaje> } | undefined;
    try {
      const mes = String(req.body?.mes ?? ''), id = Number(req.body?.propietario_id);
      const p = aEnviarA(db, mes, id);
      const c = cuentaMail();
      if (!pdf) throw new Error('Esta instalación no genera PDF');
      const adjuntos = [];
      for (const codigo of p.deptos) adjuntos.push({ filename: nombreHoja(codigo, mes), content: await pdf.generar(`/?imprimir=1&mes=${encodeURIComponent(mes)}&depto=${encodeURIComponent(codigo)}`) });
      for (const f of p.facturas) adjuntos.push({ filename: nombreFactura(f), content: await pdf.generar(`/?imprimir=1&comprobante=${f.id}`) });
      enviado = { mes, id, m: armarMensaje(db, mes, p, adjuntos) };
      await mail!.enviar(c, enviado.m);
      res.json({ fecha: registrar(db, mes, id, enviado.m, null) });
    } catch (e) {
      if (!enviado) { res.status(400).json({ error: mensaje(e) }); return; }
      const { mensaje: error, corta } = errorDeGmail(e);
      registrar(db, enviado.mes, enviado.id, enviado.m, error);
      res.status(corta ? 502 : 400).json({ error });
    }
  });
  app.post('/api/mis-comprobantes/:id/desvincular', (req, res) => intentar(res, () => desvincular(db, Number(req.params.id))));
  app.get('/api/comprobantes', (req, res) => intentar(res, () => listarComprobantes(db, String(req.query.mes ?? ''), desarrollo)));
  app.get('/api/comprobantes/:id/detalle', (req, res) => intentar(res, () => detalleComprobante(db, Number(req.params.id))));
  // PDF suelto de un comprobante: la vista imprimible (/?imprimir=1&comprobante=ID) con el generador de la hoja.
  app.get('/api/comprobantes/:id', (req, res) => intentar(res, () => datosComprobante(db, Number(req.params.id))));
  app.get('/api/comprobantes/:id/pdf', async (req, res) => {
    if (!pdf) { res.status(400).json({ error: 'Esta instalación no genera PDF' }); return; }
    try {
      const c = datosComprobante(db, Number(req.params.id));  // valida antes de abrir la ventana
      const archivo = await pdf.generar(`/?imprimir=1&comprobante=${c.id}`);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${c.asociado ? 'nota-credito' : 'factura'}-${c.letra}-${c.numero}.pdf"`);
      res.send(archivo);
    } catch (e) {
      res.status(400).json({ error: mensaje(e) });
    }
  });
  app.post('/api/comprobantes/:id/nota-credito', (req, res) => conArca(res, () => notaCredito(db, claves, Number(req.params.id), req.body, fetchArca)));

  // Las rutas nuevas van arriba de estas dos: lo que no es /api sigue a Vite/static.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `No existe ${req.method} /api${req.path}` });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(mensaje(err)); // solo el mensaje: el error de body-parser trae el cuerpo (puede tener la clave)
    res.status(500).json({ error: mensaje(err) });
  });

  return app;
}
