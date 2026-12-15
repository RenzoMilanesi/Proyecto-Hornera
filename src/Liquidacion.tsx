import { useEffect, useState, type ReactNode } from 'react';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Checkbox, Input, InputNumber, Popconfirm, Select, Space, Table, Tag, theme, Tooltip, Typography, Upload } from 'antd';
import { mesVisto } from './Asistente.tsx';
import type { TableColumnsType } from 'antd';
import type { LiquidacionDepto, LiquidacionPeriodo } from '../server/liquidacion/servicio.ts';
import { repartoCuenta, type CuentaLiquidacion } from '../server/liquidacion/motor.ts';
import type { ComparacionDepto } from '../server/liquidacion/comparar.ts';
import { enviar, get, pesos, subirArchivo } from './api.ts';
import { colores } from './tema.ts';
import { VariablesMes } from './Variables.tsx';
import { difSaldoEnPesos, soloConDiferencias } from './diferencias.ts';
import { AjustesReserva, type ReservaAjustable } from './AjustesReserva.tsx';
import { FormMovimiento, TIPOS, type Cuenta, type Movimiento } from './Movimientos.tsx';

interface Periodo {
  mes: string; estado: string; usd_cotizacion: number | null; usd_descuento_pct: number;
  usd_cotizacion_fuente: 'api' | 'manual' | null; usd_cotizacion_fecha: string | null; provisoria: number;
}
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const derecha = { align: 'right' as const, onCell: () => ({ style: { whiteSpace: 'nowrap' as const } }) };
const ars = (c: number) => (c ? pesos(c) : '');
const usd = (c: number) => (c ? pesos(c, 'USD') : '');

function Comparacion({ c }: { c?: ComparacionDepto }) {
  if (!c) return null;
  if (c.estado === 'igual') return <Tag color="green">igual al Excel</Tag>;
  if (c.estado === 'solo_excel') return <Tag color="orange">solo en el Excel</Tag>;
  if (c.estado === 'solo_app') return <Tag color="orange">no está en el Excel</Tag>;
  return <Tag color="red">{c.diferencias.length} diferencia{c.diferencias.length > 1 ? 's' : ''}</Tag>;
}

// Distribución del importe: la barra del reparto, grande en el detalle, `mini` en la fila de la tabla.
const TRAMOS = [
  { k: 'costos', nombre: 'Costos', color: colores.costos },
  { k: 'hornera', nombre: 'Hornera', color: colores.hornera },
  { k: 'gastos', nombre: 'Gastos del depto', color: colores.gastos },
  { k: 'propietario', nombre: 'Propietario', color: colores.propietario },
  { k: 'deuda', nombre: 'Deuda del propietario', color: colores.deuda },
] as const;
function BarraReparto({ c, moneda, mini }: { c: CuentaLiquidacion; moneda?: 'ARS' | 'USD'; mini?: boolean }) {
  const { token } = theme.useToken();
  const r = repartoCuenta(c);
  const ancho = r.entro + r.deuda;
  if (r.entro <= 0) return null; // ponytail: sin barra cuando no entró plata; la cuenta de abajo lo explica
  const tramos = TRAMOS.filter((t) => r[t.k] > 0);
  const pct = (v: number) => `${Math.round((v / r.entro) * 100)}%`;
  const barra = (
    <div style={{ position: 'relative' }}>
      <div style={{ display: 'flex', height: mini ? 8 : 26, minWidth: mini ? 120 : undefined, borderRadius: mini ? 4 : 6, overflow: 'hidden' }}>
        {tramos.map((t) => (
          <div key={t.k} title={mini ? undefined : `${t.nombre} ${pesos(r[t.k])}`}
            style={{ width: `${(r[t.k] / ancho) * 100}%`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600, color: token.colorText, overflow: 'hidden',
              background: t.k === 'deuda' && !mini ? `repeating-linear-gradient(45deg, ${t.color} 0 4px, ${colores.deudaRaya} 4px 8px)` : t.color }}>
            {!mini && t.k !== 'deuda' && r[t.k] / r.entro >= 0.1 ? pct(r[t.k]) : ''}
          </div>
        ))}
      </div>
      {/* Con deuda, la línea marca hasta dónde llegó lo que entró. */}
      {!mini && r.deuda > 0 && <div style={{ position: 'absolute', left: `${(r.entro / ancho) * 100}%`, top: -4, bottom: -4, borderLeft: `1.5px dashed ${token.colorText}` }} />}
    </div>
  );
  if (mini) return <Tooltip title={tramos.map((t) => <div key={t.k}>{t.nombre}: {pesos(r[t.k])}</div>)}>{barra}</Tooltip>;
  return (
    <div>
      {barra}
      {/* Cada rótulo ocupa lo mismo que su tramo, así arranca debajo de él. Si el tramo es más angosto que
          el rótulo (max-content), el rótulo se estira y corre a los siguientes en vez de pisarlos. El último
          ocupa lo que sobra: con un ancho fijo, lo estirado sumaba más del 100% y aparecía un scroll horizontal. */}
      <div style={{ display: 'flex', marginTop: 6 }}>
        {tramos.map((t, i) => (
          <div key={t.k} style={{ flex: i === tramos.length - 1 ? '1 1 0' : `0 0 ${(r[t.k] / ancho) * 100}%`,
            minWidth: 'max-content', paddingRight: 16, whiteSpace: 'nowrap' }}>
            <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: t.color, marginRight: 6 }} />
            <Typography.Text>{t.nombre}{t.k !== 'deuda' && <b> {pct(r[t.k])}</b>}</Typography.Text>
            <div><Typography.Text strong type={t.k === 'deuda' ? 'danger' : undefined}>{pesos(t.k === 'deuda' ? -r.deuda : r[t.k])}</Typography.Text></div>
            {t.k === 'propietario' && c.adelantos < 0 && <div><Typography.Text type="secondary">{pesos(-c.adelantos)} ya adelantados</Typography.Text></div>}
          </div>
        ))}
      </div>
      <div><Typography.Text type="secondary">
        Sobre {pesos(r.entro)} que entraron{r.deuda > 0 ? ': los gastos superan lo que le tocaba al propietario (la línea punteada marca lo que entró)' : ''}
        {moneda === 'USD' ? ' · En pesos; el saldo pasa a dólares en la cuenta' : ''}.
      </Typography.Text></div>
    </div>
  );
}

// La cuenta de la liquidación renglón por renglón, con lo que compone cada uno y dónde se corrige.
// Las acciones solo con el mes abierto (`editar`); un mes cerrado está congelado.
interface Edicion {
  ajustar: (r: ReservaAjustable) => void;
  movimiento: (m?: Movimiento) => void;
  variables: () => void;
  aCostos: (concepto: string, esCosto: boolean) => void;
}
// Un renglón que es suma de filas lleva `grupo` y se despliega; sus filas llevan `de` (el grupo) y van con sangría.
interface Renglon { key: string; concepto: string; importe: ReactNode; detalle?: ReactNode; total?: boolean; grupo?: string; de?: string }
// Título de cada sección del detalle, un poco más grande que el texto de las tablas.
const Titulo = ({ children }: { children: ReactNode }) => <Typography.Text strong style={{ fontSize: 16 }}>{children}</Typography.Text>;
type Fila =LiquidacionDepto['resultado']['reservas'][number] & { reserva: LiquidacionDepto['reservas'][number] };

function Detalle({ d, cambio, comparacion, movimientos, editar }: { d: LiquidacionDepto; cambio: number; comparacion?: ComparacionDepto; movimientos: Movimiento[]; editar?: Edicion }) {
  const r = d.resultado;
  const c = d.cuenta;
  const pct = `${(d.comisionPct * 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`;
  const saldo = d.moneda === 'USD' ? r.saldo.usd : r.saldo.ars;
  const enlace = (texto: string, fn?: () => void) => (fn ? <Typography.Link onClick={fn}>{texto}</Typography.Link> : texto);
  // Los gastos de conceptos que van a Costos ya están sumados en d.comisiones: se muestran aparte.
  const deCosto = movimientos.filter((m) => m.tipo === 'gasto' && m.es_costo);
  const [abiertos, setAbiertos] = useState<string[]>([]); // grupos desplegados: arrancan cerrados
  const alternar = (g: string) => setAbiertos((a) => (a.includes(g) ? a.filter((x) => x !== g) : [...a, g]));
  // Un gasto se ve en un solo lugar: en Costos si su concepto va a Costos, si no en Gastos Varios.
  // Los adelantos al propietario no son gasto: van aparte, después del valor final.
  const adelantos = movimientos.filter((m) => m.tipo === 'pre_liquidacion');
  const deVarios = movimientos.filter((m) => !deCosto.includes(m) && !adelantos.includes(m));
  const varios = deVarios.length;
  const pasar = (m: Movimiento) => editar && m.tipo === 'gasto' && m.concepto && (
    <Popconfirm title={m.es_costo ? `¿"${m.concepto}" a Gastos Varios?` : `¿"${m.concepto}" a Costos?`}
      description={m.es_costo
        ? 'Todos los gastos con este concepto se restan después de los honorarios. Solo cambian los meses abiertos.'
        : 'Todos los gastos con este concepto se restan antes de los honorarios, como las comisiones. Solo cambian los meses abiertos.'}
      okText="Pasar" cancelText="Cancelar" onConfirm={() => {
        editar.aCostos(m.concepto!, !m.es_costo);
        const destino = m.es_costo ? 'exc' : 'cos'; // se abre el destino: ahí aparece el gasto
        setAbiertos((a) => (a.includes(destino) ? a : [...a, destino]));
      }}>
      <Button size="small">{m.es_costo ? 'Pasar a Gastos Varios' : 'Pasar a Costos'}</Button>
    </Popconfirm>
  );
  const tablaMovimientos = (filas: Movimiento[]) => (
    <Table<Movimiento> size="small" pagination={false} rowKey="id" dataSource={filas} columns={[
      { title: 'Fecha', dataIndex: 'fecha', width: 110 },
      { title: 'Tipo', dataIndex: 'tipo', render: (v: string) => TIPOS[v] ?? v },
      { title: 'Concepto', dataIndex: 'concepto' },
      { title: 'Detalle', dataIndex: 'detalle', ellipsis: true },
      { title: 'ARS', dataIndex: 'importe_ars', ...derecha, render: ars },
      { title: 'USD', dataIndex: 'importe_usd', ...derecha, render: usd },
      ...(editar ? [{ title: '', key: 'ed', width: 240, render: (_: unknown, m: Movimiento) => (
        <Space>
          <Button size="small" onClick={() => editar.movimiento(m)}>Editar</Button>
          {pasar(m)}
        </Space>
      ) }] : []),
    ]} />
  );
  const costoArs = -deCosto.reduce((s, m) => s + m.importe_ars, 0);
  const costoUsd = -deCosto.reduce((s, m) => s + m.importe_usd, 0);
  // Los subrenglones de Costos van en pesos para que sumen el total; las comisiones OTA/CM son lo que falta
  // (así absorben el truncado del total, como el Excel).
  const enPesos = (m: Movimiento) => m.importe_ars + m.importe_usd * cambio;
  const comisionesPesos = c.costos + r.costosOperativos - deCosto.reduce((s, m) => s + enPesos(m), 0);
  const ota = { ars: d.comisiones.ars - costoArs, usd: d.comisiones.usd - costoUsd };
  const renglones: Renglon[] = [
    { key: 'ing', concepto: 'Ingresos operativos', importe: pesos(c.ingresosOperativos),
      detalle: <>Lo cobrado de las reservas del período{r.ingresos.usd ? ` (${pesos(r.ingresos.ars)} + ${pesos(r.ingresos.usd, 'USD')})` : ''}.{editar && ' Se corrige en cada reserva: Ajustar.'}</> },
    { key: 'cos', concepto: '− Costos', importe: pesos(c.costos), grupo: 'cos' },
    { key: 'cos-op', de: 'cos', concepto: 'Costos operativos', importe: pesos(-r.costosOperativos),
      detalle: editar ? <>Tarifa por estadía: {enlace('Variables del mes', editar.variables)}.</> : 'Tarifa por estadía.' },
    { key: 'cos-com', de: 'cos', concepto: 'Comisiones OTA/CM', importe: pesos(comisionesPesos),
      detalle: <>Fee del channel manager y las comisiones de las reservas{ota.usd ? <> ({[ars(-ota.ars), usd(-ota.usd)].filter(Boolean).join(' + ')} al cambio)</> : ''}{editar ? '. En cada reserva: Ajustar.' : '.'}</> },
    ...deCosto.map((m) => ({ key: `cos-${m.id}`, de: 'cos', concepto: m.concepto ?? 'Gasto', importe: pesos(enPesos(m)),
      detalle: (
        <Space wrap>
          <span>{m.detalle}{m.importe_usd ? ` (${pesos(m.importe_usd, 'USD')} al cambio)` : ''}</span>
          {editar && <Button size="small" onClick={() => editar.movimiento(m)}>Editar</Button>}
          {pasar(m)}
        </Space>
      ) })),
    { key: 'bru', concepto: 'Base de honorarios', importe: pesos(c.baseHonorarios), total: true },
    { key: 'hon', concepto: `− Honorarios (${pct})`, importe: pesos(c.honorarios), detalle: editar ? 'Comisión del depto: Deptos → Variables.' : undefined },
    { key: 'ini', concepto: 'Valor liquidación inicial', importe: pesos(c.valorInicial), total: true },
    { key: 'exc', concepto: '− Gastos Varios', importe: pesos(c.excepcionales), grupo: varios ? 'exc' : undefined,
      detalle: <>Gastos del depto del mes ({varios}, abajo){editar && <> · {enlace('Agregar', () => editar.movimiento())}</>}.</> },
    ...deVarios.map((m) => ({ key: `exc-${m.id}`, de: 'exc', concepto: m.concepto ?? TIPOS[m.tipo] ?? m.tipo,
      importe: pesos(enPesos(m)),
      detalle: <>{m.tipo !== 'gasto' && `${TIPOS[m.tipo] ?? m.tipo}. `}{m.detalle}{m.importe_usd ? ` (${pesos(m.importe_usd, 'USD')} al cambio)` : ''}</> })),
    { key: 'fin', concepto: 'Valor liquidación final', importe: pesos(c.valorFinal), total: true },
    { key: 'ant', concepto: 'Saldo mes anterior', importe: <>{ars(d.saldoAnterior.ars)} {usd(d.saldoAnterior.usd)}</> },
    ...(adelantos.length ? [
      { key: 'ade', concepto: '− Adelantos al propietario', importe: pesos(c.adelantos), grupo: 'ade',
        detalle: <>Lo que ya se le pagó este mes ({adelantos.length}, abajo). No es gasto: en la barra cuenta como del propietario.</> },
      ...adelantos.map((m) => ({ key: `ade-${m.id}`, de: 'ade', concepto: m.concepto ?? TIPOS[m.tipo] ?? m.tipo, importe: pesos(enPesos(m)),
        detalle: <>{m.detalle}{m.importe_usd ? ` (${pesos(m.importe_usd, 'USD')} al cambio)` : ''}</> })),
    ] : []),
    // La cuenta ya está en pesos: solo el que liquida en dólares tiene un paso más.
    ...(d.moneda === 'USD' ? [{ key: 'conv', concepto: 'Pasado a dólares', importe: '',
      detalle: 'Liquida en dólares: los pesos pasan a USD con el cambio menos la comisión de cobro.' }] : []),
    ...(d.redondeo ? [{ key: 'red', concepto: 'Redondeo', importe: pesos(d.redondeo),
      detalle: 'La cuenta usa los totales redondeados como el Excel; el saldo, los valores exactos.' }] : []),
    { key: 'sal', concepto: 'Saldo a liquidar', importe: <Typography.Text type={saldo < 0 ? 'danger' : undefined}>{pesos(saldo, d.moneda)}</Typography.Text>, total: true },
  ];
  // Reservas: las columnas de plata que no tienen nada en ninguna reserva no se muestran, y abajo va el total.
  const filas: Fila[] = r.reservas.map((l, i) => ({ ...l, reserva: d.reservas[i] }));
  const sumar = (f: (l: Fila) => number) => filas.reduce((s, l) => s + f(l), 0);
  const hay = (f: (l: Fila) => number) => filas.some((l) => f(l) !== 0);
  const comisionArs = (l: Fila) => l.reserva.comision.ars;
  const comisionUsd = (l: Fila) => l.reserva.comision.usd;
  // Comisión del medio de pago, prorrateada por noches como lo cobrado (ya está descontada de lo cobrado).
  const delPeriodo = (l: Fila, v: number) => (l.nochesTotales ? Math.round(v * l.nochesPeriodo / l.nochesTotales) : v);
  const medioArs = (l: Fila) => delPeriodo(l, l.reserva.comision_medio_ars);
  const medioUsd = (l: Fila) => delPeriodo(l, l.reserva.comision_medio_usd);
  // Lo que pagó el huésped según Stays y lo que no llegó (plataforma, medio de pago, ajustes), prorrateados como lo
  // cobrado. El descuento solo si se cobró en la moneda de la reserva: entre monedas no hay con qué restar.
  const precio = (l: Fila, m: 'ARS' | 'USD') => (l.reserva.moneda === m && l.reserva.total_factura ? delPeriodo(l, l.reserva.total_factura) : 0);
  const descuento = (l: Fila, m: 'ARS' | 'USD') => {
    const otra = m === 'ARS' ? l.importePeriodoUsd : l.importePeriodoArs;
    return precio(l, m) && !otra ? Math.round(precio(l, m) - (m === 'ARS' ? l.importePeriodoArs : l.importePeriodoUsd)) : 0;
  };
  const hayPrecio = hay((l) => precio(l, 'ARS') + precio(l, 'USD'));
  const totales: Record<string, ReactNode> = {
    reserva: 'Total', noches: `${sumar((l) => l.nochesPeriodo)} noches`,
    ars: ars(sumar((l) => l.importePeriodoArs)), usd: usd(sumar((l) => l.importePeriodoUsd)),
    tarifa: ars(sumar((l) => l.tarifaPeriodo)), com: <>{ars(sumar(comisionArs))} {usd(sumar(comisionUsd))}</>,
    medio: <>{ars(sumar(medioArs))} {usd(sumar(medioUsd))}</>,
    precio: <>{ars(sumar((l) => precio(l, 'ARS')))} {usd(sumar((l) => precio(l, 'USD')))}</>,
    descuento: <>{ars(-sumar((l) => descuento(l, 'ARS')))} {usd(-sumar((l) => descuento(l, 'USD')))}</>,
  };
  const columnasReservas: TableColumnsType<Fila> = [
    { title: 'Código Stays', key: 'reserva', render: (_: unknown, l) => <Typography.Text code>{l.reserva.codigo}</Typography.Text> },
    { title: 'Código plataforma', key: 'ota', render: (_: unknown, l) => l.reserva.codigo_ota && <Typography.Text code>{l.reserva.codigo_ota}</Typography.Text> },
    { title: 'Noches (período / total)', key: 'noches', render: (_: unknown, l) => `${l.nochesPeriodo} / ${l.nochesTotales}` },
    ...(hayPrecio ? [
      { title: <Tooltip title="Lo que pagó el huésped según Stays (total de factura de hospedaje), por las noches del período.">Precio (Stays)</Tooltip>,
        key: 'precio', ...derecha, render: (_: unknown, l: Fila) => <>{ars(precio(l, 'ARS'))} {usd(precio(l, 'USD'))}</> },
      { title: <Tooltip title="Precio − cobrado: lo que se quedaron la plataforma (Airbnb, Booking…) y el medio de pago, más los ajustes. Vacío si se cobró en otra moneda que la de la reserva.">Descuento</Tooltip>,
        key: 'descuento', ...derecha, render: (_: unknown, l: Fila) => <>{ars(-descuento(l, 'ARS'))} {usd(-descuento(l, 'USD'))}</> },
    ] : []),
    ...(hay((l) => l.importePeriodoArs) ? [{ title: 'Cobrado ARS', key: 'ars', dataIndex: 'importePeriodoArs', ...derecha, render: ars }] : []),
    ...(hay((l) => l.importePeriodoUsd) ? [{ title: 'Cobrado USD', key: 'usd', dataIndex: 'importePeriodoUsd', ...derecha, render: usd }] : []),
    ...(hay(medioArs) || hay(medioUsd) ? [{
      title: <Tooltip title="Lo que se llevó Mercado Pago, PayPal o el Link. Ya está descontado de lo cobrado. Estimada: Stays no la informó y se calculó con el % del medio de pago (Cuentas).">Comisión medio de pago</Tooltip>,
      key: 'medio', ...derecha,
      render: (_: unknown, l: Fila) => <>{ars(medioArs(l))} {usd(medioUsd(l))}{l.reserva.comision_estimada ? <Typography.Text type="secondary"> (estimada)</Typography.Text> : null}</>,
    }] : []),
    { title: 'Tarifa', key: 'tarifa', dataIndex: 'tarifaPeriodo', ...derecha, render: ars },
    ...(hay(comisionArs) || hay(comisionUsd)
      ? [{ title: 'Comisión OTA', key: 'com', ...derecha, render: (_: unknown, l: Fila) => <>{ars(comisionArs(l))} {usd(comisionUsd(l))}</> }] : []),
    ...(editar ? [{
      title: '', key: 'aj', width: 80,
      render: (_: unknown, l: Fila) => <Button size="small" onClick={() => editar.ajustar({ ...l.reserva, depto: d.codigo, excluida: 0 })}>Ajustar</Button>,
    }] : []),
  ];
  return (
    // width 0 + minWidth 100%: el detalle ocupa el ancho de la fila sin agrandarlo. La tabla de deptos es
    // `scroll.x: max-content` y con `width: 100%` las tablas de adentro se estiraban a 1.000.000 px.
    <Space orientation="vertical" style={{ width: 0, minWidth: '100%' }}>
      {comparacion?.estado === 'distinto' && (
        <Alert type="error" showIcon title="Diferencias con el Excel" description={
          <ul style={{ margin: 0, paddingLeft: 20 }}>{comparacion.diferencias.map((x, i) => (
            <li key={i}>{x.campo}{x.unidad === 'noches' ? '' : ` ${x.unidad}`}: app {x.unidad === 'noches' ? x.app : pesos(x.app, x.unidad)} · Excel {x.unidad === 'noches' ? x.excel : pesos(x.excel, x.unidad)}</li>
          ))}</ul>} />
      )}
      <Titulo>Distribución del importe</Titulo>
      <BarraReparto c={c} moneda={d.moneda} />
      <Titulo>Cuenta de la liquidación</Titulo>
      <Table<Renglon> size="small" pagination={false} showHeader={false} rowKey="key" dataSource={renglones.filter((x) => !x.de || abiertos.includes(x.de))}
        rowClassName={(x) => (x.total ? 'subtotal' : '')}
        columns={[
          { dataIndex: 'concepto', width: 240, render: (v: string, x) => (x.total ? <b>{v}</b>
            : x.grupo ? (
              <Button type="text" size="small" style={{ padding: 0, height: 'auto' }} aria-expanded={abiertos.includes(x.grupo)}
                icon={abiertos.includes(x.grupo) ? <DownOutlined /> : <RightOutlined />} onClick={() => alternar(x.grupo!)}>{v}</Button>
            ) : x.de ? <span style={{ paddingLeft: 28 }}>{v}</span> : v) },
          { dataIndex: 'importe', width: 170, ...derecha, render: (v: ReactNode, x) => (x.total ? <b>{v}</b> : v) },
          { dataIndex: 'detalle', render: (v?: ReactNode) => <Typography.Text type="secondary">{v}</Typography.Text> },
        ]} />
      <Titulo>Reservas · ingresos y costos</Titulo>
      <Table<Fila> size="small" pagination={false} rowKey={(l) => l.reserva.id} dataSource={filas} columns={columnasReservas}
        summary={() => filas.length > 1 && (
          <Table.Summary.Row className="subtotal">
            {columnasReservas.map((col, i) => (
              <Table.Summary.Cell key={col.key} index={i} align={col.align}><b>{totales[col.key as string]}</b></Table.Summary.Cell>
            ))}
          </Table.Summary.Row>
        )} />
      <Space>
        <Titulo>Gastos Varios</Titulo>
        {editar && <Button size="small" onClick={() => editar.movimiento()}>Agregar Nuevo Gasto</Button>}
      </Space>
      {varios === 0 && <Typography.Text type="secondary">Sin gastos del depto este mes{deCosto.length ? ' (los que van a Costos están en la cuenta, arriba)' : ''}.</Typography.Text>}
      {varios > 0 && tablaMovimientos(deVarios)}
      {adelantos.length > 0 && <>
        <Titulo>Adelantos al propietario</Titulo>
        {tablaMovimientos(adelantos)}
      </>}
    </Space>
  );
}

export function Liquidacion() {
  const [periodos, setPeriodos] = useState<Periodo[]>([]);
  const [mes, setMes] = useState<string>();
  mesVisto.valor = mes ?? ''; // para el asistente
  const [datos, setDatos] = useState<LiquidacionPeriodo>();
  const [error, setError] = useState<string>();
  const [cotizacion, setCotizacion] = useState<number | null>(null);
  const [comparacion, setComparacion] = useState<Map<string, ComparacionDepto>>();
  const [comparando, setComparando] = useState(false);
  const [comparado, setComparado] = useState<File>(); // para volver a comparar al cambiar la tolerancia
  const [soloDiferencias, setSoloDiferencias] = useState(false);
  const [tolerancia, setTolerancia] = useState<number | null>(null);
  const [toleranciaGuardada, setToleranciaGuardada] = useState<number | null>(null);
  const [texto, setTexto] = useState('');
  const [abiertos, setAbiertos] = useState<number[]>([]); // deptos desplegados: se resaltan
  const [variables, setVariables] = useState(false);
  const [movimientos, setMovimientos] = useState<Movimiento[]>([]);
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [conceptos, setConceptos] = useState<string[]>([]);
  const [ajustando, setAjustando] = useState<ReservaAjustable>();
  const [movimiento, setMovimiento] = useState<{ depto: string; editando?: Movimiento }>();

  const cargarPeriodos = () => get<Periodo[]>('periodos').then((ps) => {
    setPeriodos(ps);
    setMes((m) => m ?? (ps.find((p) => p.estado === 'abierto') ?? ps[0])?.mes);
    if (!ps.length) setError('No hay meses cargados: importá el Excel de un mes (Herramientas) o traelo de Stays.');
  });
  useEffect(() => {
    cargarPeriodos().catch((e) => setError(String(e)));
    get<Cuenta[]>('cuentas').then(setCuentas, () => {});
    get<{ nombre: string }[]>('conceptos').then((cs) => setConceptos(cs.map((c) => c.nombre)), () => {});
    get<{ pct: number }>('liquidacion/comparar/tolerancia').then((t) => { setTolerancia(t.pct); setToleranciaGuardada(t.pct); }, () => {});
  }, []);

  const calcular = (m: string) => {
    setError(undefined);
    setComparacion(undefined); // una comparación vieja no vale para el cálculo nuevo
    get<LiquidacionPeriodo>(`liquidacion?mes=${m}`).then((d) => { setDatos(d); setCotizacion(d.cotizacion); }, (e) => setError(String(e)));
    // Los costos excepcionales del detalle: movimientos vigentes de cada depto, sin saldo inicial ni pagos.
    get<Movimiento[]>(`movimientos?mes=${m}`).then((ms) => setMovimientos(ms.filter((x) =>
      x.estado === 'vigente' && x.depto && x.tipo !== 'saldo_inicial' && x.tipo !== 'liquidacion')), (e) => setError(String(e)));
  };
  useEffect(() => { if (mes) calcular(mes); }, [mes]);

  const periodo = periodos.find((p) => p.mes === mes);
  const guardarCotizacion = async () => {
    if (!mes || !cotizacion) return;
    try {
      await enviar(`periodos/${mes}/cotizacion`, 'PUT', { cotizacion });
      await cargarPeriodos();
      calcular(mes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const [ocupado, setOcupado] = useState<string>(); // acción en curso: 'cerrar', 'reabrir', 'pdf', 'pdf:OVL'…
  const [aviso, setAviso] = useState<string>();
  // El aviso de éxito (PDF guardado, cotización) se va solo a los 15 s.
  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(undefined), 15_000);
    return () => clearTimeout(t);
  }, [aviso]);
  const accion = async (cual: string, fn: () => Promise<unknown>, exito?: string) => {
    setOcupado(cual);
    setError(undefined);
    setAviso(undefined);
    try {
      await fn();
      if (exito) setAviso(exito);
      await cargarPeriodos();
      if (mes) calcular(mes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOcupado(undefined);
    }
  };
  const pdf = (depto?: string) => accion(depto ? `pdf:${depto}` : 'pdf', async () => {
    const r = await enviar<{ carpeta: string; archivos: string[]; en_servidor: boolean }>('liquidacion/pdf', 'POST', { mes, depto });
    setAviso(`${r.archivos.length === 1 ? 'PDF guardado' : `${r.archivos.length} PDF guardados`} en ${r.carpeta}${r.en_servidor ? ' de la PC servidor' : ''}`);
  });

  const comparar = async (archivo: File) => {
    setComparando(true);
    setError(undefined);
    try {
      const r = await subirArchivo<{ deptos: ComparacionDepto[] }>(`liquidacion/comparar?mes=${mes}`, archivo);
      setComparacion(new Map(r.deptos.map((d) => [d.codigo, d])));
      setComparado(archivo);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setComparando(false);
    }
  };
  const guardarTolerancia = async () => {
    if (tolerancia === null) { setTolerancia(toleranciaGuardada); return; } // campo vacío: vuelve al vigente
    if (tolerancia === toleranciaGuardada) return;
    try {
      await enviar('liquidacion/comparar/tolerancia', 'PUT', { pct: tolerancia });
      setToleranciaGuardada(tolerancia);
      if (comparado && comparacion) await comparar(comparado);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Orden por Saldo: los que liquidan en dólares, pasados a pesos al cambio del mes, para compararlos con el resto.
  const saldoEnPesos = (d: LiquidacionDepto) => (d.moneda === 'USD' ? d.resultado.saldo.usd * (datos?.cambio ?? 0) : d.resultado.saldo.ars);
  // Orden por Reparto: la parte de lo que entró que le queda al propietario (con deuda, negativa).
  const parteDelPropietario = (d: LiquidacionDepto) => {
    const r = repartoCuenta(d.cuenta);
    return r.entro > 0 ? (r.propietario - r.deuda) / r.entro : 0;
  };
  const difSaldo = (d: LiquidacionDepto) => difSaldoEnPesos(d, comparacion?.get(d.codigo), datos?.cambio ?? 0);
  const columnas: TableColumnsType<LiquidacionDepto> = [
    { title: 'Depto', dataIndex: 'codigo', width: 80, render: (v: string) => <b>{v}</b>, sorter: (a, b) => a.codigo.localeCompare(b.codigo) },
    { title: 'Propietario', dataIndex: 'propietario', ellipsis: true, sorter: (a, b) => a.propietario.localeCompare(b.propietario) },
    { title: 'Noches', key: 'noches', width: 90, render: (_: unknown, d) => `${d.resultado.nochesOcupadas} / ${d.resultado.nochesDisponibles}` },
    { title: 'Reparto', key: 'reparto', width: 160, render: (_: unknown, d) => <BarraReparto c={d.cuenta} mini />,
      sorter: (a, b) => parteDelPropietario(a) - parteDelPropietario(b) },
    {
      title: 'Saldo', key: 'saldo', ...derecha, sorter: (a, b) => saldoEnPesos(a) - saldoEnPesos(b),
      render: (_: unknown, d) => {
        const valor = d.moneda === 'USD' ? d.resultado.saldo.usd : d.resultado.saldo.ars;
        return <Typography.Text type={valor < 0 ? 'danger' : undefined} strong>{pesos(valor, d.moneda)}</Typography.Text>;
      },
    },
    ...(comparacion ? [
      { title: 'Excel', key: 'excel', width: 150, render: (_: unknown, d: LiquidacionDepto) => <Comparacion c={comparacion.get(d.codigo)} /> },
      {
        title: 'Dif. saldo', key: 'difSaldo', ...derecha,
        sorter: (a: LiquidacionDepto, b: LiquidacionDepto) => Math.abs(difSaldo(a) ?? 0) - Math.abs(difSaldo(b) ?? 0),
        render: (_: unknown, d: LiquidacionDepto) => {
          const v = comparacion.get(d.codigo)?.difSaldo;
          return v ? <Typography.Text type={v < 0 ? 'danger' : undefined}>{pesos(v, d.moneda)}</Typography.Text> : '';
        },
      },
    ] : []),
    {
      title: '', key: 'pdf', width: 70,
      render: (_: unknown, d: LiquidacionDepto) => (
        <Button size="small" loading={ocupado === `pdf:${d.codigo}`} disabled={!!ocupado} onClick={() => pdf(d.codigo)}
          title={periodo?.estado === 'abierto' ? 'Vista previa: el mes todavía está abierto' : undefined}>PDF</Button>
      ),
    },
  ];
  const t = texto.trim().toLowerCase();
  const buscados = (datos?.deptos ?? []).filter((d) => !t || d.codigo.toLowerCase().includes(t) || d.propietario.toLowerCase().includes(t));
  const visibles = comparacion && soloDiferencias ? soloConDiferencias(buscados, comparacion, datos?.cambio ?? 0) : buscados;
  const suma = (f: (d: LiquidacionDepto) => number) => visibles.reduce((s, d) => s + f(d), 0);
  // Saldos a favor de los propietarios; lo que falta transferir (descontando pagos) está en Transferencias.
  const saldos = (m: 'ARS' | 'USD') => suma((d) => (d.moneda === m ? Math.max(0, m === 'USD' ? d.resultado.saldo.usd : d.resultado.saldo.ars) : 0));
  const resumen = comparacion && [...comparacion.values()].reduce((s, c) => ({ ...s, [c.estado]: (s[c.estado] ?? 0) + 1 }), {} as Record<string, number>);
  const soloExcel = comparacion && [...comparacion.values()].filter((c) => c.estado === 'solo_excel').map((c) => c.codigo);

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap size="large">
          <Select style={{ width: 160 }} value={mes} onChange={setMes} placeholder="Mes"
            options={periodos.map((p) => ({ value: p.mes, label: `${p.mes} · ${p.estado}` }))} />
          {periodo && <Tag color={periodo.estado === 'abierto' ? 'blue' : 'green'}>{periodo.estado === 'abierto' ? 'abierto: los números todavía cambian' : 'cerrado'}</Tag>}
          <Space>
            <span>Dólar cripto al cierre</span>
            <InputNumber min={1} decimalSeparator="," value={cotizacion} onChange={setCotizacion} disabled={periodo?.estado !== 'abierto'} style={{ width: 120 }} />
            {periodo?.estado === 'abierto' && <Button onClick={guardarCotizacion} disabled={!cotizacion || cotizacion === datos?.cotizacion}>Guardar</Button>}
            {periodo?.usd_cotizacion_fuente === 'manual' && <Tag>manual</Tag>}
            {periodo?.usd_cotizacion_fuente === 'api' && periodo.usd_cotizacion_fecha && (
              <Tag color={periodo.provisoria ? 'orange' : 'green'}>{periodo.provisoria ? 'provisoria' : 'API'} · {ddmm(periodo.usd_cotizacion_fecha)}</Tag>
            )}
            {periodo?.estado === 'abierto' && (
              <Button loading={ocupado === 'dolar'} disabled={!!ocupado}
                onClick={() => accion('dolar', async () => {
                  const r = await enviar<{ aviso?: string }>(`periodos/${mes}/cotizacion/traer`, 'POST', {});
                  if (r.aviso) setAviso(r.aviso);
                })}>Pedir a la API</Button>
            )}
            {datos?.cambio != null && <Typography.Text type="secondary">cambio: {datos.cambio.toLocaleString('es-AR', { maximumFractionDigits: 2 })}</Typography.Text>}
          </Space>
          {mes && <Button onClick={() => setVariables(true)}>Variables del mes</Button>}
          <Upload accept=".xlsx" showUploadList={false} disabled={!datos?.cambio || comparando}
            beforeUpload={(archivo) => { comparar(archivo); return false; }}>
            <Button loading={comparando} disabled={!datos?.cambio}>Comparar con el Excel del mes</Button>
          </Upload>
          <Tooltip title="Diferencia con el Excel que se acepta como igual, en % del valor del Excel (por el dólar del momento). Las noches tienen que coincidir.">
            <InputNumber min={0} max={50} step={0.5} decimalSeparator="," suffix="%" prefix="Tolerancia" style={{ width: 160 }}
              value={tolerancia} onChange={setTolerancia} onBlur={guardarTolerancia} onPressEnter={guardarTolerancia} />
          </Tooltip>
          {periodo?.estado === 'abierto' && (
            <Popconfirm title={`¿Cerrar ${mes}?`}
              description={<>La liquidación queda guardada y el mes congelado. Se puede reabrir mientras no haya pagos.
                {periodo.provisoria && periodo.usd_cotizacion_fecha
                  ? <><br /><Typography.Text type="warning">La cotización es provisoria (del {ddmm(periodo.usd_cotizacion_fecha)}), no la del cierre.</Typography.Text></> : null}</>}
              okText="Cerrar mes" cancelText="No" disabled={!datos?.cambio}
              onConfirm={() => accion('cerrar', () => enviar(`periodos/${mes}/cerrar`, 'POST', {}), `${mes} cerrado.`)}>
              <Button type="primary" disabled={!datos?.cambio || !!ocupado} loading={ocupado === 'cerrar'}>Cerrar mes</Button>
            </Popconfirm>
          )}
          {periodo?.estado === 'cerrado' && (
            <>
              <Button disabled={!!ocupado} loading={ocupado === 'pdf'} onClick={() => pdf()}>PDF de todos los deptos</Button>
              <Popconfirm title={`¿Reabrir ${mes}?`} description="Se borra la liquidación guardada y se vuelve a calcular. No se puede si ya hay pagos."
                okText="Reabrir" cancelText="No"
                onConfirm={() => accion('reabrir', () => enviar(`periodos/${mes}/reabrir`, 'POST', {}), `${mes} reabierto.`)}>
                <Button danger disabled={!!ocupado} loading={ocupado === 'reabrir'}>Reabrir mes</Button>
              </Popconfirm>
            </>
          )}
        </Space>
      </Card>

      {mes && <VariablesMes mes={mes} abierto={variables} alCerrar={(guardado) => { setVariables(false); if (guardado) calcular(mes); }} />}
      <AjustesReserva reserva={ajustando} alCerrar={(guardado) => { setAjustando(undefined); if (guardado && mes) calcular(mes); }} />
      {mes && <FormMovimiento abierto={!!movimiento} mes={mes} editando={movimiento?.editando} depto={movimiento?.depto}
        deptos={(datos?.deptos ?? []).map((d) => d.codigo)} cuentas={cuentas} conceptos={conceptos}
        alCerrar={(guardado) => { setMovimiento(undefined); if (guardado) calcular(mes); }} />}
      {error && <Alert type="error" showIcon title={error} />}
      {aviso && <Alert type="success" showIcon closable title={aviso} onClose={() => setAviso(undefined)} />}
      {datos?.avisos.length ? <Alert type="warning" showIcon title="Avisos" description={<ul style={{ margin: 0, paddingLeft: 20 }}>{datos.avisos.map((a, i) => <li key={i}>{a}</li>)}</ul>} /> : null}
      {resumen && (
        <Alert type={resumen.distinto || resumen.solo_excel || resumen.solo_app ? 'warning' : 'success'} showIcon
          title={`Comparación con el Excel: ${resumen.igual ?? 0} iguales, ${resumen.distinto ?? 0} con diferencias`
            + (resumen.solo_app ? `, ${resumen.solo_app} solo en la app` : '')}
          description={soloExcel?.length ? `Hojas del Excel sin liquidación en la app: ${soloExcel.join(', ')}` : undefined} />
      )}

      <Space wrap size="middle">
        <Input.Search allowClear placeholder="Buscar depto o propietario" style={{ width: 280 }} value={texto} onChange={(e) => setTexto(e.target.value)} />
        {comparacion && (
          <Checkbox checked={soloDiferencias} onChange={(e) => setSoloDiferencias(e.target.checked)}>
            Solo con diferencias, de mayor a menor
          </Checkbox>
        )}
        {datos && (
          <Typography.Text type="secondary">
            {visibles.length} deptos · Bruto <b>{pesos(suma((d) => d.resultado.bruto))}</b> · Honorarios <b>{pesos(suma((d) => d.resultado.honorarios))}</b>
            {' '}· Saldos <b>{pesos(saldos('ARS'))}</b> · <b>{pesos(saldos('USD'), 'USD')}</b>
          </Typography.Text>
        )}
      </Space>
      <Table<LiquidacionDepto> rowKey="deptoId" size="small" pagination={false} sticky scroll={{ x: "max-content" }} loading={!datos && !error}
        dataSource={visibles} columns={columnas}
        rowClassName={(d) => (abiertos.includes(d.deptoId) ? 'fila-abierta' : '')}
        expandable={{
          expandedRowKeys: abiertos, onExpandedRowsChange: (k) => setAbiertos(k as number[]), expandedRowClassName: () => 'detalle-abierto',
          expandedRowRender: (d) => <Detalle d={d} cambio={datos?.cambio ?? 0} comparacion={comparacion?.get(d.codigo)} movimientos={movimientos.filter((m) => m.depto === d.codigo)}
            editar={periodo?.estado === 'abierto' ? {
              ajustar: setAjustando, variables: () => setVariables(true),
              movimiento: (m) => setMovimiento({ depto: d.codigo, editando: m }),
              aCostos: (concepto, esCosto) => enviar('conceptos/costo', 'PUT', { nombre: concepto, es_costo: esCosto })
                .then(() => mes && calcular(mes), (e) => setError(e instanceof Error ? e.message : String(e))),
            } : undefined} />,
        }} />
    </Space>
  );
}
