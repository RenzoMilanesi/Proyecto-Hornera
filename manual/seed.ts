// Base de demo con datos FICTICIOS para las capturas del manual. Uso: node seed.ts <carpeta userData>
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const P = new URL('../server/', import.meta.url).href;
const { abrirDb } = await import(P + 'db.ts');
const { anularMovimiento, crearMovimiento, transferir } = await import(P + 'movimientos.ts');
const { cerrarPeriodo } = await import(P + 'liquidacion/cierre.ts');
const { listarTransferencias, pagarLiquidacion } = await import(P + 'liquidacion/pagos.ts');
const { crearGastoAjeno } = await import(P + 'gastosAjenos.ts');
const limpieza = await import(P + 'limpieza.ts');
const tarjeta = await import(P + 'tarjeta.ts');

const dir = process.argv[2];
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'rol.json'), JSON.stringify({ rol: 'servidor' }));
const db = abrirDb(join(dir, 'hornera.db'));

db.exec(`
INSERT INTO configuracion(clave, valor) VALUES ('pc.nombre', 'PC de la oficina');
INSERT INTO plataforma(nombre_stays, nombre, codigo, gestiona_pago, comision_pct) VALUES
  ('API airbnb', 'Airbnb', 'A', 1, 0.03), ('API booking', 'Booking', 'B', 0, 0.15), ('Directo', 'Directo', 'D', 0, 0);
INSERT INTO propietario(nombre, cuit, cbu, moneda_liquidacion, fiscal_razon_social, fiscal_doc_tipo, fiscal_doc_nro, fiscal_condicion_iva, fiscal_domicilio) VALUES
  ('Pérez, Ana', '27111111112', '0000003100000000000001', 'ARS', 'Pérez Ana', 80, '27111111112', 'consumidor_final', 'Calle Falsa 123, Rosario'),
  ('Gómez, Luis', '20222222223', '0000003100000000000002', 'ARS', NULL, NULL, NULL, NULL, NULL),
  ('Fernández, Clara', NULL, '0000003100000000000003', 'USD', NULL, NULL, NULL, NULL, NULL),
  ('Ruiz, Marcos', '20333333334', NULL, 'ARS', NULL, NULL, NULL, NULL, NULL);
INSERT INTO depto(codigo, nombre, direccion, tipologia, propietario_id, comision_pct) VALUES
  ('ALM', 'Hornera Almendro', 'Av. Ejemplo 100, 3° A', '1 dormitorio', 1, 0.20),
  ('BOS', 'Hornera Bosque', 'Av. Ejemplo 100, 5° B', 'monoambiente', 1, 0.20),
  ('CED', 'Hornera Cedro', 'Bv. Ficticio 2000, 8° C', '2 dormitorios', 2, 0.18),
  ('DUR', 'Hornera Durazno', 'Pasaje Inventado 45', '1 dormitorio', 3, 0.20),
  ('ESC', 'Hornera Escalada', 'Calle Demo 789, PB', '3 dormitorios', 4, 0.22);
INSERT INTO cuenta(nombre, moneda) VALUES ('Banco Ejemplo', 'ARS'), ('Mercado Pago', 'ARS'), ('Efectivo USD', 'USD');
INSERT INTO medio_pago(stays_id, nombre, tipo_stays, moneda, descuenta_comision, cuenta_id) VALUES
  ('mp1', 'Mercado Pago Hornera', 'mercadopago', 'ARS', 1, 2),
  ('ab1', 'Airbnb USD', 'user', 'USD', 0, 3),
  ('tr1', 'Transferencia bancaria', 'user', 'ARS', 0, 1),
  ('pp1', 'PayPal', 'paypal', 'USD', 1, NULL);
INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta, domicilio, ambiente) VALUES
  ('Emisor Demo', 'Demo Emisor', '20123456786', 'monotributista', 3, 'Calle Ejemplo 1, Rosario', 'homologacion'),
  ('Emisora Prueba', 'Prueba Emisora', '27123456785', 'monotributista', 2, 'Calle Ejemplo 2, Rosario', 'homologacion');
`);

const periodo = db.prepare(`INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, usd_cotizacion,
  usd_cotizacion_fuente, costo_hora_limpieza, servicio_limpieza, servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento,
  tarifa_base, adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd) VALUES (?, ?, ?, ?, ?, ?, 'manual', 800000, 1120000, 600000, 200000,
  500000, 400000, 4840000, 900000, 1500000, 3000000, 500)`);
const meses = [['2026-08', '2026-09'], ['2026-09', '2026-10'], ['2026-10', '2026-11']];
for (const [m, sig] of meses) periodo.run(m, `${m}-01`, `${sig}-01`, `${m}-28`, `${sig}-10`, m === '2026-10' ? 1460 : 1400);

const reserva = db.prepare(`INSERT INTO reserva(codigo, depto_id, plataforma_id, llegada, salida, huespedes, moneda, estado_stays, huesped_nombre,
  raw_json, sincronizada_en, hora_llegada, hora_salida) VALUES (?, ?, ?, ?, ?, ?, ?, 'Confirmada', ?, '{}', '2026-10-15 10:00:00', '14:00', '10:00')`);
const pago = db.prepare(`INSERT INTO pago(stays_id, reserva_id, medio_pago_id, tipo, estado, descripcion, importe, comision, fecha_pago, raw_json)
  VALUES (?, ?, ?, 'credit', 'completed', 'Pago', ?, ?, ?, '{}')`);
const huespedes = ['Juan Ejemplo', 'María Prueba', 'Carlos Demo', 'Laura Ficticia', 'Pedro Muestra', 'Sofía Inventada'];
let n = 0;
for (const [m] of meses) {
  for (let depto = 1; depto <= 5; depto++) {
    for (let k = 0; k < 3; k++) {
      n++;
      const dia = 2 + k * 9 + depto;
      const noches = 3 + ((n * 7) % 5);
      const ll = `${m}-${String(dia).padStart(2, '0')}`;
      const sal = new Date(Date.parse(ll) + noches * 864e5).toISOString().slice(0, 10);
      const plat = 1 + (n % 3);
      const usd = plat === 1;
      const codigo = `DM${String(n).padStart(3, '0')}`;
      const id = Number(reserva.run(codigo, depto, plat, ll, sal, 2 + (n % 3), usd ? 'USD' : 'ARS', huespedes[n % 6]).lastInsertRowid);
      const importe = usd ? noches * (4500 + depto * 500) : noches * (65000 + depto * 9000) * 100;
      const medio = usd ? 2 : plat === 2 ? 3 : 1;
      // Una de MP sin comisión cargada: aparece el aviso "falta la comisión".
      pago.run(`p${n}`, id, medio, importe, medio === 1 && n !== 14 ? Math.round(importe * 0.07) : null, ll);
    }
  }
}

const mov = (m: string, fecha: string, depto: string | null, tipo: string, concepto: string, detalle: string, ars: number, usd: number, cuenta: number | null) =>
  crearMovimiento(db, { mes: m, fecha, depto, tipo, concepto, detalle, importe_ars: ars, importe_usd: usd, cuenta_id: cuenta });
for (const [m] of meses) {
  mov(m, `${m}-05`, 'ALM', 'gasto', 'EPE', 'Factura de luz', -3850000, 0, 1);
  mov(m, `${m}-07`, 'CED', 'gasto', 'Expensas', 'Expensas del mes', -9200000, 0, 1);
  mov(m, `${m}-12`, 'ESC', 'gasto', 'Cerrajería', 'Copia de llaves', -1500000, 0, 2);
  mov(m, `${m}-15`, null, 'gasto', 'Viáticos', 'Movilidad del equipo', -2200000, 0, 2);
  mov(m, `${m}-20`, 'BOS', 'gasto', 'Ferretería', 'Lamparitas y pilas', -780000, 0, 2);
}
mov('2026-08', '2026-08-01', null, 'saldo_inicial', 'Saldo inicial', 'Saldo del banco al 01/08', 450000000, 0, 1);
mov('2026-08', '2026-08-01', null, 'saldo_inicial', 'Saldo inicial', 'Saldo de MP al 01/08', 120000000, 0, 2);
mov('2026-08', '2026-08-01', null, 'saldo_inicial', 'Saldo inicial', 'Caja en dólares', 0, 300000, 3);
mov('2026-10', '2026-10-09', 'DUR', 'pre_liquidacion', 'Adelanto', 'Adelanto pedido por la propietaria', 0, -20000, 3);
// Gastos personales (no son de Hornera) y vencimientos de servicios que paga Hornera.
for (const [m] of meses) {
  crearGastoAjeno(db, { fecha: `${m}-08`, codigo: 'CAY', descripcion: 'Farmacia', importe: 1850000 });
  crearGastoAjeno(db, { fecha: `${m}-14`, codigo: 'LAU', descripcion: 'Nafta', importe: 2400000 });
  crearGastoAjeno(db, { fecha: `${m}-22`, codigo: 'CAY/LAU', descripcion: 'Supermercado', importe: 3100000 });
  crearGastoAjeno(db, { fecha: `${m}-25`, codigo: 'CASA', descripcion: 'Gas de la casa', importe: 1200000 });
}
db.exec(`
INSERT INTO concepto(nombre) VALUES ('TGI'), ('API');
INSERT INTO depto_servicio(depto_id, concepto_id, cuenta, titular, paga, dia, cada_meses, mes_desde) VALUES
  (1, (SELECT id FROM concepto WHERE nombre = 'EPE'), '1234567', 'Pérez Ana', 'hornera', 10, 1, 1),
  (3, (SELECT id FROM concepto WHERE nombre = 'TGI'), 'TGI-4455', 'Gómez Luis', 'hornera', 28, 2, 2),
  (5, (SELECT id FROM concepto WHERE nombre = 'API'), '09-876543', 'Ruiz Marcos', 'hornera', 15, 1, 1);`);
transferir(db, { mes: '2026-10', fecha: '2026-10-18', desde_cuenta_id: 1, hacia_cuenta_id: 3, importe_desde: 146000000, importe_hacia: 100000, detalle: 'Compra de dólares' });

cerrarPeriodo(db, '2026-08');
const pagos08: Record<string, number> = {};
for (const t of listarTransferencias(db, '2026-08')) if (t.pendiente > 0) pagos08[t.codigo] = pagarLiquidacion(db, t.liquidacionId, { cuenta_id: t.moneda === 'USD' ? 3 : 1, fecha: '2026-09-10', importe: t.pendiente, detalle: 'Transferencia' });
// Pagos de agosto anulados (sus facturas, más abajo) antes de cerrar septiembre: con septiembre cerrado ya no se puede.
anularMovimiento(db, pagos08.ESC);
anularMovimiento(db, pagos08.DUR);
cerrarPeriodo(db, '2026-09');
const [alm, bos, ced] = listarTransferencias(db, '2026-09');
const pagoAlm = pagarLiquidacion(db, alm.liquidacionId, { cuenta_id: 1, fecha: '2026-10-10', importe: alm.pendiente, detalle: 'Transferencia' });
const pagoCed = pagarLiquidacion(db, ced.liquidacionId, { cuenta_id: 1, fecha: '2026-10-10', importe: Math.round(ced.pendiente / 2), detalle: 'Primera parte' });
void bos;
// Factura de prueba (homologación) del pago de ALM: datos inventados, sin pasar por ARCA.
db.prepare(`INSERT INTO comprobante(periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta, numero, cae, cae_vencimiento,
  fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, creado_en) VALUES
  ((SELECT id FROM periodo WHERE mes = '2026-09'), 1, 1, ?, 1, 11, 3, 15, '76123456789012', '2026-10-20', '2026-10-10', '2026-09-01', '2026-09-30',
   ?, ?, 'aprobado', 'homologacion', '2026-10-10 12:00:00')`)
  .run(pagoAlm, 9500000, JSON.stringify({ razon_social: 'Pérez Ana', doc_tipo: 80, doc_nro: '27111111112', condicion_iva: 'consumidor_final', domicilio: 'Calle Falsa 123, Rosario' }));

// Más ejemplos para la pantalla Comprobantes (octubre): un rechazo pendiente, una factura anulada por su NC y una
// factura de un pago anulado esperando su NC. Fuera de ALM y BOS, que salen en las capturas.
const comprobante = db.prepare(`INSERT INTO comprobante(periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta,
  numero, cae, cae_vencimiento, fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, motivo, request_json, response_json,
  asociado_id, creado_en) VALUES ((SELECT id FROM periodo WHERE mes = ?), (SELECT id FROM depto WHERE codigo = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
  'homologacion', ?, ?, ?, ?, ?)`);
const receptor = (razon_social: string, doc_nro: string) =>
  JSON.stringify({ razon_social, doc_tipo: 80, doc_nro, condicion_iva: 'consumidor_final', domicilio: 'Calle Demo 789, Rosario' });
const gomez = receptor('Gómez Luis', '20222222223');
const ruiz = receptor('Ruiz Marcos', '20333333334');
const sep = ['2026-09-01', '2026-09-30'], ago = ['2026-08-01', '2026-08-31'];
comprobante.run('2026-09', 'CED', 2, pagoCed, 2, 11, 2, null, null, null, '2026-10-11', ...sep, 4000000, gomez, 'rechazado',
  '10015: El número de documento del receptor no es válido', '{"cbteTipo":11,"numero":5}',
  '<FECAESolicitarResult><FeCabResp><Resultado>R</Resultado></FeCabResp></FECAESolicitarResult>', null, '2026-10-11 09:30:00');
const facEsc = comprobante.run('2026-08', 'ESC', 4, pagos08.ESC, 2, 11, 2, 4, '76123456789104', '2026-10-22', '2026-10-12', ...ago, 5200000, ruiz,
  'aprobado', null, '{"cbteTipo":11,"numero":4}', '<FECAESolicitarResult><FeCabResp><Resultado>A</Resultado></FeCabResp></FECAESolicitarResult>',
  null, '2026-10-12 10:00:00').lastInsertRowid;
comprobante.run('2026-08', 'ESC', 4, pagos08.ESC, 2, 13, 2, 1, '76123456789201', '2026-10-25', '2026-10-15', ...ago, 5200000, ruiz,
  'aprobado', null, '{"cbteTipo":13,"numero":1}', '<FECAESolicitarResult><FeCabResp><Resultado>A</Resultado></FeCabResp></FECAESolicitarResult>',
  facEsc, '2026-10-15 11:00:00');
comprobante.run('2026-08', 'DUR', 3, pagos08.DUR, 1, 11, 3, 16, '76123456789016', '2026-10-26', '2026-10-16', ...ago, 3000000,
  receptor('Fernández Clara', '27444444449'), 'aprobado', null, '{"cbteTipo":11,"numero":16}', null, null, '2026-10-16 12:00:00');

// Lo facturado en ARCA (Mis Comprobantes): una factura a un propietario hecha por fuera y una a otro receptor.
db.exec(`INSERT INTO comprobante_arca(emisor_id, fecha, cbte_tipo, punto_venta, numero, numero_hasta, cae, doc_tipo, doc_nro, receptor, importe, importado_en) VALUES
  (2, '2026-10-05', 11, 1, 31, 31, '76100000000031', 80, '20333333334', 'RUIZ MARCOS', 6100000, '2026-10-20 09:00:00'),
  (2, '2026-10-12', 11, 1, 32, 32, '76100000000032', 99, '0', 'CONSUMIDOR FINAL', 2500000, '2026-10-20 09:00:00');`);

// Limpieza: tareas del Form de septiembre y octubre, una liquidación pagada y una pendiente.
limpieza.guardarPlus(db, { 'Check-Out': { modo: 'horas', valor: 30 }, 'Cambio Blanqueria': { modo: 'pesos', valor: 500000 } });
const tarea = db.prepare('INSERT INTO tarea_limpieza(fecha, depto_id, operaria, tipo, minutos) VALUES (?, ?, ?, ?, ?)');
const chicas = ['Rocío', 'Belén', 'Marta'];
const tipos: [string, number][] = [['Limpieza', 120], ['Check-Out', 45], ['Check-In', 20], ['Cambio Blanqueria', 30], ['Limpieza', 150]];
for (let i = 0; i < 70; i++) {
  const dia = new Date(Date.parse('2026-09-10') + Math.floor(i / 2) * 864e5).toISOString().slice(0, 10);
  const [tipo, min] = tipos[i % tipos.length];
  tarea.run(dia, i % 7 === 6 ? null : 1 + (i % 5), chicas[i % 3], i % 7 === 6 ? 'Oficina' : tipo, min);
}
const liqSep = limpieza.crearLiquidacion(db, { desde: '2026-09-10', hasta: '2026-09-30', precio_hora: 450000, ajuste: 0, ajuste_nota: null });
limpieza.pagarLiquidacion(db, liqSep, { fecha: '2026-10-03', cuenta_id: 2 });
limpieza.crearLiquidacion(db, { desde: '2026-10-01', hasta: '2026-10-15', precio_hora: 450000, ajuste: -500000, ajuste_nota: 'Descuento de un adelanto' });

// Tarjetas: un resumen de Visa de octubre (FICTICIO) contra los gastos de arriba. EPE, ferretería y farmacia cruzan solos;
// los viajes se vinculan a mano a "Movilidad del equipo", la comisión se ignora y quedan pendientes el súper, una
// suscripción en dólares y los sellos.
const consumo = (fecha: string, detalle: string, ars: number, usd = 0) =>
  ({ fecha, detalle, cuota: null, comprobante: null, titular: 'TITULAR DEMO', importe_ars: ars, importe_usd: usd });
const { resumen_id: visa } = tarjeta.guardarResumen(db, { tarjeta: 'VISA', numero: 'VI0000DEMO', cierre: '2026-10-22', aviso: null, consumos: [
  consumo('2026-10-05', 'EPE SANTA FE 000123456789', 3850000), consumo('2026-10-08', 'FARMACIA DEMO', 1850000),
  consumo('2026-10-03', 'PAYU*AR*UBER', 620000), consumo('2026-10-06', 'PAYU*AR*UBER', 480000),
  consumo('2026-10-11', 'PAYU*AR*UBER', 550000), consumo('2026-10-15', 'PAYU*AR*UBER', 550000),
  consumo('2026-10-12', 'STREAMING DEMO USD 12,99', 0, 1299), consumo('2026-10-14', 'PAYU*AR*PAYUBOOKINGCOM', 2530000),
  consumo('2026-10-18', 'SUPERMERCADO DEMO', 4100000), consumo('2026-10-20', 'FERRETERIA DEMO', 780000),
  consumo('2026-10-22', 'IMPUESTO DE SELLOS $', 185000),
] });
const consumos = (patron: string) => (db.prepare('SELECT id FROM consumo_tarjeta WHERE resumen_id = ? AND detalle LIKE ?').all(visa, patron) as { id: number }[]).map((c) => c.id);
const movilidad = db.prepare(`SELECT m.id FROM movimiento m JOIN periodo p ON p.id = m.periodo_id WHERE p.mes = '2026-10' AND m.detalle = 'Movilidad del equipo'`).get() as { id: number };
tarjeta.vincular(db, consumos('%UBER'), { movimiento_id: movilidad.id });
// La demo repite los gastos todos los meses: el cruce solo los ve ambiguos y los deja pendientes; acá se eligen los de octubre.
const deOctubre = (detalle: string) => (db.prepare(`SELECT m.id FROM movimiento m JOIN periodo p ON p.id = m.periodo_id
  WHERE p.mes = '2026-10' AND m.detalle = ?`).get(detalle) as { id: number }).id;
tarjeta.vincular(db, consumos('EPE%'), { movimiento_id: deOctubre('Factura de luz') });
tarjeta.vincular(db, consumos('FERRETERIA%'), { movimiento_id: deOctubre('Lamparitas y pilas') });
const farmacia = db.prepare(`SELECT id FROM gasto_ajeno WHERE fecha = '2026-10-08' AND codigo = 'CAY'`).get() as { id: number };
tarjeta.vincular(db, consumos('FARMACIA%'), { gasto_ajeno_id: farmacia.id });
tarjeta.ignorar(db, consumos('%BOOKING%'), 'Comisión de Booking: ya la descuenta la plataforma');

const hist = db.prepare('INSERT INTO historico_mensual(depto_id, mes, noches_ocupadas) VALUES (?, ?, ?)');
for (let i = 1; i <= 7; i++) for (let d = 1; d <= 5; d++) hist.run(d, `2026-0${i}`, 12 + ((i * d * 5) % 15));
// Gastos por Telegram (plan 086): contactos y mensajes FICTICIOS del mes en curso (la pantalla muestra el mes de hoy).
const hoy = new Date().toISOString().slice(0, 7);
db.exec(`INSERT INTO contacto_telegram(id, nombre, estado, creado_en) VALUES
  (101, 'Juan Demo', 'autorizado', '${hoy}-01T10:00:00-03:00'), (102, 'Sofía Demo', 'autorizado', '${hoy}-01T10:05:00-03:00'),
  (103, 'Nuevo Demo', 'pendiente', '${hoy}-05T09:00:00-03:00')`);
const msj = db.prepare(`INSERT INTO mensaje_telegram(update_id, chat_id, message_id, contacto_id, texto, estado, respuesta, error, creado_en)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
msj.run(1, 101, 1, 101, 'pagué 12000 al plomero en ALM', 'cargado', 'Anotado: $ 12.000,00 · ALM · plomero', null, `${hoy}-02T11:20:00-03:00`);
msj.run(2, 102, 2, 102, 'vidrios 8000', 'ignorado', '¿De qué depto es?', null, `${hoy}-03T15:02:00-03:00`);
msj.run(3, 102, 3, 102, 'vidrios 8000\nBOS', 'cargado', 'Anotado: $ 8.000,00 · BOS · vidrios', null, `${hoy}-03T15:04:00-03:00`);
msj.run(4, 101, 4, 101, 'expensas CED 45000', 'error', 'No pude anotarlo, la oficina lo va a revisar.', 'No hay conexión con Anthropic: revisá internet.', `${hoy}-04T08:45:00-03:00`);
msj.run(5, 103, 5, 103, 'hola', 'ignorado', 'Hola Nuevo Demo. Todavía no estás habilitado para anotar gastos: le avisé a la oficina para que te habilite.', null, `${hoy}-05T09:00:00-03:00`);

db.close();
console.log('ok', dir);
