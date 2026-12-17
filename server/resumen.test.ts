// Correr: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { abrirDb } from './db.ts';
import { arco, elasticidadDelMes, evolucion, metricas, resumenDelMes, resumenHornera } from './resumen.ts';

const periodo = (db: DatabaseSync, mes: string, inicio: string, cierre: string, estado: string) => db.prepare(`
  INSERT INTO periodo(mes, fecha_inicio, fecha_cierre_reservas, fecha_corte_gastos, fecha_pago, usd_cotizacion, usd_descuento_pct,
    costo_hora_limpieza, servicio_limpieza, servicio_lavanderia, prestamo_blanqueria, gestion_operativa, mantenimiento,
    tarifa_base, adicional_huesped, cargo_tramo_1, cargo_tramo_2, cm_fee_usd, estado)
  VALUES (?, ?, ?, ?, ?, 1000, 0, 1, 1, 1, 1, 1, 1, 1000000, 100000, 100000, 100000, 2500, ?) RETURNING id`)
  .get(mes, inicio, cierre, cierre, cierre, estado) as { id: number };

// Liquidación cerrada mínima: honorarios se guardan negativos (vista del propietario).
const liquidacion = (db: DatabaseSync, periodoId: number, deptoId: number, ocupadas: number, bruto: number, costos: number, honorarios: number) => db.prepare(`
  INSERT INTO liquidacion(periodo_id, depto_id, cambio, comision_pct, noches_disponibles, noches_ocupadas, cant_reservas,
    ingresos_ars, ingresos_usd, costos_operativos, comisiones_ars, comisiones_usd, bruto, honorarios, saldo_anterior_ars,
    saldo_anterior_usd, movimientos_ars, movimientos_usd, conversion_ars, conversion_usd, saldo_final_ars, saldo_final_usd, calculada_en)
  VALUES (?, ?, 1000, 0.2, 30, ?, 2, 0, 0, ?, 0, 0, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 'x')`).run(periodoId, deptoId, ocupadas, costos, bruto, honorarios);

test('resumen de un mes cerrado: KPIs por depto, resultado de Hornera y saldos de cuentas', () => {
  const db = abrirDb(':memory:');
  const abril = periodo(db, '2026-04', '2026-04-01', '2026-05-01', 'abierto').id;
  db.exec(`
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1), ('BBB', 'Depto B', 1);
    INSERT INTO cuenta(nombre, moneda) VALUES ('Banco A', 'ARS'), ('Caja USD', 'USD');`);
  liquidacion(db, abril, 1, 20, 10000000, 1000000, -2000000);
  liquidacion(db, abril, 2, 10, 5000000, 500000, -1000000);
  const mov = db.prepare(`INSERT INTO movimiento(periodo_id, fecha, depto_id, tipo, importe_ars, importe_usd, cuenta_id, creado_en) VALUES (?, '2026-04-10', ?, ?, ?, ?, ?, 'x')`);
  mov.run(abril, null, 'gasto', -400000, 0, 1);        // gasto de la empresa: resta
  mov.run(abril, null, 'ingreso', 0, 5000, 2);         // ingreso de la empresa en USD
  mov.run(abril, 1, 'gasto', -300000, 0, 1);           // gasto de un depto: lo paga el propietario, no cuenta
  mov.run(abril, null, 'saldo_inicial', 9000000, 0, 1); // no es resultado
  db.exec(`UPDATE periodo SET estado = 'cerrado'`);

  const r = resumenDelMes(db, '2026-04');
  assert.equal(r.estado, 'cerrado');
  assert.deepEqual(r.deptos.map((d) => [d.codigo, d.noches_ocupadas, d.honorarios]), [['AAA', 20, 2000000], ['BBB', 10, 1000000]]);
  // Sin detalle de reservas (mes del Excel), el alojamiento es bruto − costos operativos.
  assert.deepEqual(r.totales, {
    noches_disponibles: 60, noches_ocupadas: 30, noches_propietario: 0, reservas: 4, bruto: 15000000, alojamiento: 13500000,
    valor_inicial: 10500000, noches_venta: 60, noches_vendidas: 30, ocupacion: 0.5, adr: 450000, revpar: 225000, neto_noche: 350000,
    revpar_mediana: 225000, honorario_efectivo: 0.2,
  });
  // 30.000 honorarios + 15.000 costos operativos − 4.000 de gastos de la empresa
  assert.deepEqual(r.resultado, { honorarios: 3000000, costos_operativos: 1500000, empresa: { ars: -400000, usd: 5000 }, total_ars: 4100000 });
  assert.deepEqual(r.cuentas.map((c: any) => [c.nombre, c.saldo]), [['Banco A', 9000000 - 400000 - 300000], ['Caja USD', 5000]]);
});

test('resumen del mes abierto sin cotización: avisa y no tiene deptos', () => {
  const db = abrirDb(':memory:');
  periodo(db, '2026-05', '2026-05-01', '2026-06-01', 'abierto');
  db.exec(`UPDATE periodo SET usd_cotizacion = NULL`);
  const r = resumenDelMes(db, '2026-05');
  assert.equal(r.deptos.length, 0);
  assert.match(r.avisos[0], /Falta la cotización/);
  assert.throws(() => resumenDelMes(db, '2030-01'), /No existe el período/);
});

test('evolución: meses cerrados con su resultado y, antes, solo las noches del histórico', () => {
  const db = abrirDb(':memory:');
  db.exec(`
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1), ('BBB', 'Depto B', 1);
    INSERT INTO historico_mensual(depto_id, mes, noches_ocupadas) VALUES (1, '2024-10', 12), (2, '2024-10', 8), (1, '2026-04', 99);`);
  const abril = periodo(db, '2026-04', '2026-04-01', '2026-05-01', 'abierto').id;
  periodo(db, '2026-05', '2026-05-01', '2026-06-01', 'abierto'); // abierto: no entra
  liquidacion(db, abril, 1, 20, 10000000, 1000000, -2000000);
  db.prepare(`INSERT INTO movimiento(periodo_id, fecha, tipo, importe_ars, creado_en) VALUES (?, '2026-04-10', 'gasto', -400000, 'x')`).run(abril);
  db.exec(`UPDATE periodo SET estado = 'cerrado' WHERE mes = '2026-04'`);

  assert.deepEqual(evolucion(db).map((f: any) => ({ ...f })), [
    { mes: '2024-10', noches_disponibles: null, noches_ocupadas: 20, ocupacion: null, adr: null, revpar: null, reservas: null, bruto: null,
      honorarios: null, costos_operativos: null, empresa_ars: null, resultado_ars: null, personales: null },
    // 2026-04 sale de la liquidación, no del histórico (99)
    { mes: '2026-04', noches_disponibles: 30, noches_ocupadas: 20, ocupacion: 20 / 30, adr: 450000, revpar: 300000, reservas: 2, bruto: 10000000,
      honorarios: 2000000, costos_operativos: 1000000, empresa_ars: -400000, resultado_ars: 2600000, personales: 0 },
  ]);
});

test('resumen de Hornera: conceptos, personales aparte, lo que falta pagar, disponible y facturado sin contar dos veces', () => {
  const db = abrirDb(':memory:');
  db.exec(`
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO propietario(nombre, es_hornera) VALUES ('Hornera', 1);
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1), ('HOR', 'Depto de Hornera', 2);
    INSERT INTO cuenta(nombre, moneda) VALUES ('Banco A', 'ARS');
    INSERT INTO concepto(nombre) VALUES ('Limpieza'), ('Monotributo');
    INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta) VALUES ('Emisor Uno', 'Emisor Uno SRL', '20111111112', 'monotributista', 2);
    -- sin facturas: uno de baja y uno de homologación no aparecen
    INSERT INTO emisor(nombre, razon_social, cuit, condicion_iva, punto_venta, ambiente, activo, tope) VALUES
      ('De Baja', 'De Baja SRL', '27222222228', 'monotributista', 2, 'produccion', 0, NULL), ('Prueba', 'Prueba SRL', '20333333331', 'monotributista', 2, 'homologacion', 1, NULL),
      -- uno activo de producción sin facturas sí aparece, con su tope
      ('Sin Facturas', 'Sin Facturas SRL', '20444444442', 'monotributista', 2, 'produccion', 1, 5000000);`);
  const marzo = periodo(db, '2026-03', '2026-03-01', '2026-04-01', 'abierto').id;
  const abril = periodo(db, '2026-04', '2026-04-01', '2026-05-01', 'abierto').id;
  liquidacion(db, marzo, 1, 20, 10000000, 1000000, -2000000);
  liquidacion(db, marzo, 2, 20, 10000000, 1000000, -2000000);
  db.exec(`UPDATE liquidacion SET saldo_final_ars = 1000000`); // a AAA se le deben $10.000; a HOR también, pero es de Hornera
  const mov = db.prepare(`INSERT INTO movimiento(periodo_id, fecha, depto_id, tipo, concepto_id, importe_ars, cuenta_id, creado_en)
    VALUES (?, ?, ?, ?, ?, ?, 1, 'x') RETURNING id`);
  mov.get(abril, '2026-04-01', null, 'saldo_inicial', null, 5000000);
  const pago = mov.get(marzo, '2026-04-05', 1, 'liquidacion', null, -400000) as { id: number }; // pagó $4.000 de los $10.000
  mov.get(abril, '2026-04-06', null, 'gasto', 1, -100000);
  mov.get(abril, '2026-04-07', null, 'gasto', 2, -50000);
  mov.get(abril, '2026-04-08', null, 'gasto', null, -20000);
  db.exec(`
    INSERT INTO gasto_ajeno(periodo_id, fecha, codigo, importe, creado_en) VALUES (${abril}, '2026-04-09', 'CAY', 30000, 'x'), (${abril}, '2026-04-10', 'CAY', 10000, 'x');
    INSERT INTO liquidacion_limpieza(desde, hasta, precio_hora, plus_json, ajuste, creado_en) VALUES ('2026-04-01', '2026-04-15', 1, '{}', 70000, 'x');
    INSERT INTO comprobante(periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta, numero, cae, cae_vencimiento,
      fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, creado_en)
    VALUES (${marzo}, 1, 1, ${pago.id}, 1, 11, 2, 1, 'x', '2026-04-15', '2026-04-05', '2026-03-01', '2026-03-31', 80000, '{}', 'aprobado', 'produccion', 'x');
    -- la misma factura importada de Mis Comprobantes (no suma de nuevo), una por fuera, su NC y una del año pasado
    INSERT INTO comprobante_arca(emisor_id, fecha, cbte_tipo, punto_venta, numero, numero_hasta, importe, importado_en) VALUES
      (1, '2026-04-05', 11, 2, 1, 1, 80000, 'x'), (1, '2026-04-20', 11, 1, 7, 7, 50000, 'x'),
      (1, '2026-04-21', 13, 1, 1, 1, 50000, 'x'), (1, '2026-01-10', 11, 1, 3, 3, 20000, 'x'), (1, '2025-01-10', 11, 1, 2, 2, 999999, 'x');`);
  db.exec(`UPDATE periodo SET estado = 'cerrado' WHERE mes = '2026-03'`);

  const h = resumenHornera(db, '2026-04', '2026-04-23');
  assert.equal(h.estado, 'abierto');
  assert.deepEqual(h.conceptos.map((c) => [c.concepto, c.ars]), [['Limpieza', -100000], ['Monotributo', -50000], ['Sin concepto', -20000]]);
  assert.deepEqual(h.personales.map((p) => [p.codigo, p.importe]), [['CAY', 40000]]);
  assert.deepEqual(h.pendiente.limpieza.map((l) => l.total), [70000]);
  assert.deepEqual(h.pendiente.propietarios, [{ codigo: 'AAA', propietario: 'Propietario Uno', moneda: 'ARS', pendiente: 600000 }]);
  assert.equal(h.pendiente.mes_propietarios, '2026-03');
  // Banco: 50.000 − 4.000 − 1.000 − 500 − 200 = 44.300; menos 6.000 a propietarios y 700 de limpieza
  assert.deepEqual(h.disponible, { ars: 4430000 - 600000 - 70000, usd: 0 });
  assert.deepEqual(h.facturado.map((f) => ({ ...f })), [{ emisor: 'Emisor Uno', tope: null, mes: 80000, anio: 100000 },
    { emisor: 'Sin Facturas', tope: 5000000, mes: 0, anio: 0 }]);
  // Lo facturado según ARCA cargado a mano cuenta en el año de su fecha, no en el mes; otro año, no.
  db.exec(`UPDATE emisor SET facturado_inicial = 7000, facturado_al = '2026-03-31' WHERE nombre = 'Sin Facturas'`);
  assert.deepEqual(resumenHornera(db, '2026-04', '2026-04-23').facturado.at(-1), { emisor: 'Sin Facturas', tope: 5000000, mes: 0, anio: 7000 });
  assert.equal(resumenHornera(db, '2026-04', '2027-01-02').facturado.find((f) => f.emisor === 'Sin Facturas')?.anio, 0);
});

test('métricas: la estadía del propietario no es noche vendida ni a la venta', () => {
  // 30 disponibles (sin bloqueos), 20 ocupadas de las que 5 son del propietario.
  const m = metricas({ noches_disponibles: 30, noches_ocupadas: 20, noches_propietario: 5, alojamiento: 1500000, valor_inicial: 900000 });
  assert.deepEqual(m, { noches_venta: 25, noches_vendidas: 15, ocupacion: 0.6, adr: 100000, revpar: 60000, neto_noche: 60000 });
  assert.equal(m.revpar, (m.adr ?? 0) * (m.ocupacion ?? 0)); // RevPAR = ADR × ocupación
  assert.deepEqual(metricas({ noches_disponibles: 0, noches_ocupadas: 0, noches_propietario: 0, alojamiento: 0, valor_inicial: 0 }),
    { noches_venta: 0, noches_vendidas: 0, ocupacion: null, adr: null, revpar: null, neto_noche: null });
});

test('elasticidad: arco entre meses, deja afuera el precio quieto y avisa todo lo que la debilita', () => {
  assert.equal(arco(0, 0), null);
  assert.equal(arco(100, 110), 10 / 105);
  const db = abrirDb(':memory:');
  db.exec(`
    INSERT INTO propietario(nombre) VALUES ('Propietario Uno');
    INSERT INTO depto(codigo, nombre, propietario_id) VALUES ('AAA', 'Depto A', 1), ('BBB', 'Depto B', 1);`);
  assert.equal(elasticidadDelMes(db, '2026-04').confianza, 'sin datos'); // sin períodos
  const marzo = periodo(db, '2026-03', '2026-03-01', '2026-04-01', 'abierto').id;
  const abril = periodo(db, '2026-04', '2026-04-01', '2026-05-01', 'abierto').id;
  // AAA: ADR $10.000 → $11.000 y ocupación 20/30 → 15/30: (−1/6 ÷ 7/12) / (1/10.5) = −3.
  liquidacion(db, marzo, 1, 20, 21000000, 1000000, 0);
  liquidacion(db, abril, 1, 15, 17500000, 1000000, 0);
  // BBB: el ADR casi no cambia ($10.000 → $10.200): queda afuera.
  liquidacion(db, marzo, 2, 10, 10500000, 500000, 0);
  liquidacion(db, abril, 2, 12, 12740000, 500000, 0);
  db.exec(`UPDATE periodo SET estado = 'cerrado'`);

  const e = elasticidadDelMes(db, '2026-04');
  assert.equal(e.base, '2026-03');
  assert.equal(e.tipo, 'mensual');
  assert.deepEqual(e.deptos, { AAA: -3 });
  assert.equal(e.mediana, -3);
  assert.equal(e.confianza, 'muy baja');
  for (const aviso of [/mezcla precio y demanda/, /el mes anterior/, /Solo 1 depto/, /1 depto\(s\) quedan afuera/, /viene.* del Excel/]) {
    assert.ok(e.avisos.some((a) => aviso.test(a)), String(aviso));
  }
});
