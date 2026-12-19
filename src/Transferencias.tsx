// Transferencias a propietarios de un mes cerrado: qué se le paga a cada uno, "marcar pagado"
// (genera el movimiento "Liquidacion periodo") y la lista para el banco en Excel. En el mes abierto, los adelantos.
// Cada pago y adelanto lleva sus comprobantes de transferencia (plan 091).
import { Fragment, useEffect, useState } from 'react';
import { Alert, Button, Card, Checkbox, Form, Input, InputNumber, Modal, Popconfirm, Radio, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { mesVisto } from './Asistente.tsx';
import { BarraTope } from './Emisores.tsx';
import { Clips, ElegirAdjuntos, FormAdjuntos, type AAdjuntar, type Adjunto } from './Adjuntos.tsx';
import type { TableColumnsType } from 'antd';
import { excel, type Columna } from './columnas.ts';
import type { Adelanto, AdelantosDepto, FacturaDePago, FacturaExterna, Transferencia } from '../server/liquidacion/pagos.ts';
import type { FacturaExterna as Externa } from '../server/misComprobantes.ts';
import type { LoteAFacturar } from '../server/facturacion.ts';
import type { AEnviar } from '../server/mails.ts';
import { descargarPdfComprobante, entradaPlata, enviar, fecha, fechaPorDefecto, get, hoy, nivelTope, pesos, red, simbolo, useUnaVez } from './api.ts';

interface Periodo { mes: string; estado: string; fecha_pago: string }
interface Cuenta { id: number; nombre: string; moneda: 'ARS' | 'USD'; activo: number }
const derecha = { align: 'right' as const, onCell: () => ({ style: { whiteSpace: 'nowrap' as const } }) };

// `delMes`: comprobantes ya subidos del propietario en el mes, para tildar el de una transferencia que cubre varios deptos.
export function FormPago({ t, fecha, cuentas, delMes, alCerrar }: { t?: Omit<Transferencia, 'adelantos'>; fecha: string; cuentas: Cuenta[]; delMes?: Adjunto[]; alCerrar: (guardado: boolean, pagoId?: number) => void }) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  const [adjuntos, setAdjuntos] = useState<Adjunto[]>([]);
  useEffect(() => {
    if (t) { setError(undefined); setAdjuntos([]); form.setFieldsValue({ cuenta_id: null, fecha, importe: t.pendiente / 100, detalle: 'Transferencia' }); }
  }, [t, fecha, form]);
  const guardar = async () => {
    const v = await form.validateFields();
    try {
      const { id } = await enviar<{ id: number }>(`liquidaciones/${t!.liquidacionId}/pagar`, 'POST', { cuenta_id: v.cuenta_id ?? null, fecha: v.fecha, importe: Math.round(v.importe * 100), detalle: v.detalle, adjuntos: adjuntos.map((a) => a.id) });
      alCerrar(true, id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const [guardarUnaVez, guardando] = useUnaVez(guardar);
  return (
    <Modal open={!!t} title={t && `Pago de la liquidación de ${t.codigo}`} okText="Marcar pagado" cancelText="Cancelar" onOk={guardarUnaVez} confirmLoading={guardando} width={560}
      onCancel={() => alCerrar(false)} destroyOnHidden>
      {t && (
        <dl className="ficha">
          <dt>Propietario</dt><dd><b>{t.propietario}</b></dd>
          <dt>CBU/CVU</dt>
          <dd>{t.esHornera ? <Tag>Nosotros</Tag> : t.cbu ? <Typography.Text copyable code>{t.cbu}</Typography.Text> : <Tag color="orange">no informado</Tag>}</dd>
          <dt>Pendiente</dt><dd><Typography.Text strong style={{ fontSize: 18 }}>{pesos(t.pendiente, t.moneda)}</Typography.Text></dd>
        </dl>
      )}
      <Form form={form} layout="vertical">
        <Space wrap align="start" size="middle">
          <Form.Item label="Fecha" name="fecha" rules={[{ required: true }]}><Input type="date" style={{ width: 170 }} /></Form.Item>
          <Form.Item label="Importe" name="importe" rules={[{ required: true }, { type: 'number', min: 0.01, message: 'Mayor que 0' }]}
            extra={<>Menos que lo pendiente si se paga en partes. <Typography.Link onClick={() => t && form.setFieldValue('importe', t.pendiente / 100)}>Todo lo pendiente</Typography.Link></>}>
            <InputNumber {...entradaPlata} prefix={simbolo(t?.moneda)} style={{ width: 220 }} />
          </Form.Item>
        </Space>
        <Form.Item label="Sale de la cuenta" name="cuenta_id" extra={`Solo cuentas en ${t?.moneda ?? ''}. Vacío si no sale de una cuenta (por ejemplo, el depto propio).`}>
          <Select allowClear placeholder="Sin cuenta" options={cuentas.filter((c) => c.activo && c.moneda === t?.moneda).map((c) => ({ value: c.id, label: c.nombre }))} />
        </Form.Item>
        <Form.Item label="Detalle" name="detalle"><Input /></Form.Item>
        <Form.Item label="Comprobantes de la transferencia" extra="Opcional: se pueden sumar después. Van en el mail del mes al propietario.">
          <ElegirAdjuntos valor={adjuntos} onChange={setAdjuntos} delMes={delMes} alError={setError} />
        </Form.Item>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

// "Saldado por fuera": una deuda de antes de la app que ya se resolvió. No registra pago, no toca cuentas ni se factura.
// Con `t`, la liquidación de un depto; con `hasta`, todo lo pendiente de los meses cerrados hasta ese mes (carga inicial).
export type Saldar = { t: Omit<Transferencia, 'adelantos'>; hasta?: undefined } | { hasta: string; cantidad: number; t?: undefined };
export function FormSaldado({ s, alCerrar }: { s?: Saldar; alCerrar: (guardado: boolean) => void }) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (s) { setError(undefined); form.setFieldsValue({ fecha: hoy(), nota: '' }); }
  }, [s, form]);
  const guardar = async () => {
    const v = await form.validateFields();
    try {
      if (s?.t) await enviar(`liquidaciones/${s.t.liquidacionId}/saldado-fuera`, 'POST', v);
      else await enviar('transferencias/saldado-fuera', 'POST', { ...v, hasta: s!.hasta });
      alCerrar(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const [guardarUnaVez, guardando] = useUnaVez(guardar);
  return (
    <Modal open={!!s} title={s?.t ? `Saldado por fuera: ${s.t.codigo}` : `Saldar por fuera todo lo pendiente hasta ${s?.hasta ?? ''}`}
      okText="Marcar saldado" cancelText="Cancelar" onOk={guardarUnaVez} confirmLoading={guardando} width={560} onCancel={() => alCerrar(false)} destroyOnHidden>
      {s?.t && (
        <dl className="ficha">
          <dt>Propietario</dt><dd><b>{s.t.propietario}</b></dd>
          <dt>{s.t.pendiente < 0 ? 'Debe' : 'Pendiente'}</dt>
          <dd><Typography.Text strong style={{ fontSize: 18 }}>{pesos(Math.abs(s.t.pendiente), s.t.moneda)}</Typography.Text></dd>
        </dl>
      )}
      {s?.hasta && (
        <dl className="ficha">
          <dt>Meses</dt><dd>Los cerrados hasta <b>{s.hasta}</b></dd>
          <dt>Deptos de {s.hasta}</dt><dd><b>{s.cantidad}</b> con algo pendiente o que deben</dd>
        </dl>
      )}
      <Typography.Paragraph type="secondary">
        Para deudas que ya se resolvieron fuera de la app. Deja de figurar como pendiente y no pasa al mes siguiente,
        pero no registra un pago: no mueve ninguna cuenta ni se factura. Se puede desmarcar.
      </Typography.Paragraph>
      <Form form={form} layout="vertical">
        <Form.Item label="Fecha en que se saldó" name="fecha" rules={[{ required: true }]}><Input type="date" style={{ width: 170 }} /></Form.Item>
        <Form.Item label="Nota" name="nota"><Input placeholder="Pagado en efectivo antes de usar la app" /></Form.Item>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export interface EmisorLista {
  id: number; nombre: string; ambiente: 'homologacion' | 'produccion'; activo: number; certificado: { vence: string } | null; tiene_clave: boolean;
  tope: number | null; facturado_anio: number;   // centavos, desde el 01/01 (plan 093)
}
// El tope del monotributo solo se mira en producción: una factura de homologación es de prueba y no suma.
export const conTope = (e?: EmisorLista): e is EmisorLista & { tope: number } => !!e && e.ambiente === 'produccion' && !!e.tope;
const anio = () => hoy().slice(0, 4);
interface Propuesta {
  ofrece: boolean; motivo?: string; honorarios: number; facturado?: number; propuesto?: number;
  mes: string; codigo: string; propietario: string; importe_pago: number; fecha_pago: string;
  externas?: Externa[];   // hechas por fuera de Hornera al mismo propietario (plan 036)
}
const numeroCbte = (pv: number, n: number) => `${String(pv).padStart(5, '0')}-${String(n).padStart(8, '0')}`;

// Factura de los honorarios de un pago (plan 031). El pago ya está registrado: si ARCA falla, queda pendiente.
export interface AFacturar { pagoId: number; codigo: string; moneda: 'ARS' | 'USD' }
export function FormFactura({ a, alCerrar }: { a?: AFacturar; alCerrar: (cambio: boolean) => void }) {
  const [form] = Form.useForm();
  const [emisores, setEmisores] = useState<EmisorLista[]>([]);
  const [p, setP] = useState<Propuesta>();
  const [error, setError] = useState<string>();
  const [revisar, setRevisar] = useState(false);   // ARCA pudo haber autorizado el intento anterior
  const [intento, setIntento] = useState(false);   // quedó un intento guardado: el padre recarga
  const [emitiendo, setEmitiendo] = useState(false);
  const [ignorar, setIgnorar] = useState(false);    // "no es ninguna de estas": emitir igual
  const emisorId = Form.useWatch('emisor_id', form) as number | undefined;
  const importe = Form.useWatch('importe', form) as number | undefined;
  useEffect(() => {
    if (!a) return;
    setError(undefined); setRevisar(false); setIntento(false); setP(undefined); setIgnorar(false);
    form.resetFields();
    get<EmisorLista[]>('emisores').then((es) => setEmisores(es.filter((e) => e.activo && e.certificado && e.tiene_clave)));
  }, [a, form]);
  useEffect(() => {
    if (!a) return;
    get<Propuesta>(`pagos/${a.pagoId}/factura${emisorId ? `?emisor=${emisorId}` : ''}`).then((x) => {
      setP(x);
      if (x.ofrece && form.getFieldValue('importe') == null) form.setFieldValue('importe', x.propuesto! / 100);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [a, emisorId, form]);
  // Aviso, no error: el importe es libre (plan 031).
  const pasa = !!p?.ofrece && importe != null && p.facturado! + Math.round(importe * 100) > p.honorarios;
  // Tope del monotributo (plan 093): cómo queda el emisor con esta factura. Avisa, no impide.
  const emisor = emisores.find((e) => e.id === emisorId);
  const tope = conTope(emisor) ? emisor.tope : null;
  const conFactura = (emisor?.facturado_anio ?? 0) + Math.round((importe ?? 0) * 100);
  const nivel = tope ? nivelTope(conFactura, tope) : null;
  const externas = p?.externas ?? [];
  const vincular = async (x: Externa) => {
    try {
      await enviar(`mis-comprobantes/${x.id}/vincular`, 'POST', { movimiento_id: a!.pagoId });
      alCerrar(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const emitir = async () => {
    const v = await form.validateFields().catch(() => null);  // los errores ya se ven en los campos
    if (!v) return;
    setEmitiendo(true);
    try {
      await enviar(`pagos/${a!.pagoId}/factura`, 'POST', { emisor_id: v.emisor_id, importe: Math.round(v.importe * 100), revisado: revisar, ignorar_externas: ignorar });
      alCerrar(true);
    } catch (e) {
      setIntento(true);
      setRevisar(!!(e as { cuerpo?: { revisar?: number } }).cuerpo?.revisar);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setEmitiendo(false);
    }
  };
  return (
    <Modal open={!!a} title={a && `Facturar este pago de ${a.codigo}`} okText={revisar ? 'Ya lo revisé: emitir igual' : 'Emitir'} cancelText="Ahora no"
      onOk={emitir} onCancel={() => alCerrar(intento)} width={externas.length ? 720 : 560} confirmLoading={emitiendo} okButtonProps={{ disabled: !p?.ofrece || (externas.length > 0 && !ignorar) }} destroyOnHidden>
      {a && p && (
        <dl className="ficha">
          <dt>Propietario</dt><dd><b>{p.propietario}</b></dd>
          <dt>Pago</dt><dd><b>{pesos(p.importe_pago, a.moneda)}</b> · {p.fecha_pago}</dd>
          <dt>Honorarios</dt><dd>{pesos(p.honorarios)} de {p.mes}{p.ofrece && <> · ya facturado {pesos(p.facturado!)}</>}</dd>
          {tope && <><dt>Tope {anio()}</dt><dd><BarraTope facturado={conFactura} tope={tope} /></dd></>}
        </dl>
      )}
      {externas.length > 0 && (
        <>
          <Typography.Text strong type="warning">En ARCA ya hay {externas.length === 1 ? 'una factura' : `${externas.length} facturas`} a {p!.propietario} hecha{externas.length === 1 ? '' : 's'} por fuera de Hornera</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
            Salen de lo importado de Mis Comprobantes. Si una es de este pago, vinculala: el pago queda facturado y no se emite otra.
          </Typography.Paragraph>
          <Table<Externa> size="small" pagination={false} rowKey="id" dataSource={externas} style={{ marginBottom: 12 }} columns={[
            { title: 'Fecha', dataIndex: 'fecha' },
            { title: 'Factura', key: 'n', render: (_: unknown, x) => <b>{numeroCbte(x.punto_venta, x.numero)}</b> },
            { title: 'Emisor', dataIndex: 'emisor' },
            { title: 'Importe', dataIndex: 'importe', align: 'right', render: (v: number) => pesos(v) },
            { title: '', key: 'v', align: 'right', render: (_: unknown, x) => <Button size="small" type="primary" onClick={() => vincular(x)}>Es esta</Button> },
          ]} />
        </>
      )}
      <Form form={form} layout="vertical" disabled={!!p && !p.ofrece}>
        <Space wrap align="start" size="middle">
          <Form.Item label="Emisor" name="emisor_id" rules={[{ required: true, message: 'Elegí quién factura' }]}
            validateStatus={nivel === 'cerca' || nivel === 'pasa' ? 'warning' : undefined}
            help={nivel === 'pasa' ? `Con esta factura ${emisor!.nombre} pasa el tope del monotributo.`
              : nivel === 'cerca' ? `Con esta factura ${emisor!.nombre} llega al ${Math.round((100 * conFactura) / tope!)} % del tope.` : undefined}
            extra={!emisores.length && 'Ningún emisor tiene el certificado cargado (Hornera → Emisores).'}>
            <Select style={{ width: 220 }} placeholder="Quién factura"
              options={emisores.map((e) => ({ value: e.id, label: e.ambiente === 'produccion' ? e.nombre : `${e.nombre} (homologación)` }))} />
          </Form.Item>
          <Form.Item label="Importe" name="importe" rules={[{ required: true }, { type: 'number', min: 0.01, message: 'Mayor que 0' }]}
            validateStatus={pasa ? 'warning' : undefined} help={pasa ? 'Con esta factura lo facturado del mes pasa los honorarios del depto.' : undefined}
            extra="En pesos: la parte de los honorarios que corresponde a este pago.">
            <InputNumber {...entradaPlata} prefix="$" style={{ width: 220 }} />
          </Form.Item>
        </Space>
        {externas.length > 0 && <Checkbox checked={ignorar} onChange={(e) => setIgnorar(e.target.checked)}>No es ninguna de estas: emitir igual</Checkbox>}
      </Form>
      {p && !p.ofrece && <Alert type="info" showIcon title={`No se factura: ${p.motivo}`} />}
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

// Facturar en lote los pagos del mes sin factura (plan 082). Emite de a uno con la ruta de un pago: el servidor
// no encola dos a la vez. Sin conexión con ARCA (o con el servidor) corta: el resto fallaría igual.
type FilaLote = LoteAFacturar['incluidos'][number] & { marcada: boolean; importe: number; emisor_id?: number; resultado?: { ok: boolean; texto: string } };
export function FormLoteFacturas({ mes, alCerrar }: { mes?: string; alCerrar: (cambio: boolean) => void }) {
  const [emisores, setEmisores] = useState<EmisorLista[]>([]);
  const [emisorId, setEmisorId] = useState<number>();
  const [filas, setFilas] = useState<FilaLote[]>();
  const [excluidos, setExcluidos] = useState<LoteAFacturar['excluidos']>([]);
  const [emitiendo, setEmitiendo] = useState(false);
  const [emitido, setEmitido] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!mes) return;
    setError(undefined); setEmitido(false); setFilas(undefined); setEmisorId(undefined);
    get<EmisorLista[]>('emisores').then((es) => {
      const activos = es.filter((e) => e.activo && e.certificado && e.tiene_clave);
      setEmisores(activos);
      setEmisorId(activos[0]?.id);
    }, (e) => setError(String(e)));
  }, [mes]);
  useEffect(() => {
    if (!mes || !emisorId) return;
    get<LoteAFacturar>(`facturas/a-facturar?mes=${mes}&emisor=${emisorId}`).then((l) => {
      setFilas(l.incluidos.map((x) => ({ ...x, marcada: !x.aviso, importe: x.propuesto / 100, emisor_id: emisorId })));
      setExcluidos(l.excluidos);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [mes, emisorId]);
  const cambiar = (pagoId: number, c: Partial<FilaLote>) => setFilas((fs) => fs?.map((f) => (f.pagoId === pagoId ? { ...f, ...c } : f)));
  const marcadas = (filas ?? []).filter((f) => f.marcada && !f.resultado?.ok);
  // Tope del monotributo con todo el lote (plan 093): lo marcado, emitido o no, de cada emisor de producción con tope.
  // Lo ya emitido sigue contando: facturado_anio es de cuando se abrió la ventana.
  const conLote = emisores.filter(conTope).map((e) => {
    const suyas = (filas ?? []).filter((f) => f.marcada && f.emisor_id === e.id);
    return { e, n: suyas.length, total: e.facturado_anio + suyas.reduce((s, f) => s + Math.round((f.importe || 0) * 100), 0) };
  }).filter((x) => x.n > 0);
  const emitir = async () => {
    if (marcadas.some((f) => !f.importe || f.importe <= 0 || !f.emisor_id)) return setError('Cada factura marcada necesita emisor e importe mayor que 0.');
    setError(undefined); setEmitiendo(true);
    let ok = 0;
    for (const f of marcadas) {
      try {
        const r = await enviar<{ puntoVenta: number; numero: number }>(`pagos/${f.pagoId}/factura`, 'POST', { emisor_id: f.emisor_id, importe: Math.round(f.importe * 100) });
        const prueba = emisores.find((e) => e.id === f.emisor_id)?.ambiente === 'homologacion';
        cambiar(f.pagoId, { resultado: { ok: true, texto: `${prueba ? 'prueba' : 'emitida'} n.º ${numeroCbte(r.puntoVenta, r.numero)}` } });
        ok++;
      } catch (e) {
        const { status, cuerpo } = e as { status?: number; cuerpo?: { revisar?: number } };
        cambiar(f.pagoId, { marcada: !cuerpo?.revisar, resultado: { ok: false, texto: cuerpo?.revisar ? `Revisar en ARCA: ${(e as Error).message}` : (e as Error).message } });
        if (!status || status === 502) {
          setError(`Sin conexión: se emitieron ${ok} de ${marcadas.length}. Lo que falta se factura después, desde acá o de a uno.`);
          break;
        }
      }
    }
    setEmitiendo(false); setEmitido(true);
  };
  const columnas: TableColumnsType<FilaLote> = [
    { title: '', key: 'm', width: 32, render: (_: unknown, f) => <Checkbox checked={f.marcada} disabled={emitiendo || !!f.resultado?.ok} onChange={(e) => cambiar(f.pagoId, { marcada: e.target.checked })} /> },
    { title: 'Depto', dataIndex: 'codigo', render: (v: string) => <b>{v}</b> },
    { title: 'Propietario', dataIndex: 'propietario', ellipsis: true },
    { title: 'Pago', dataIndex: 'fecha_pago', render: (v: string) => fecha(v) },
    {
      title: 'Importe', key: 'importe', width: 156, render: (_: unknown, f) => (
        <InputNumber {...entradaPlata} prefix="$" size="small" style={{ width: 140 }} value={f.importe} disabled={emitiendo || !!f.resultado?.ok}
          status={f.aviso ? 'warning' : undefined} title={f.aviso ?? undefined} onChange={(v) => cambiar(f.pagoId, { importe: v ?? 0 })} />
      ),
    },
    {
      title: 'Emisor', key: 'emisor', width: 220, render: (_: unknown, f) => (
        <Select size="small" style={{ width: '100%' }} value={f.emisor_id} disabled={emitiendo || !!f.resultado?.ok} onChange={(v) => cambiar(f.pagoId, { emisor_id: v })}
          options={emisores.map((e) => ({ value: e.id, label: e.ambiente === 'produccion' ? e.nombre : `${e.nombre} (homologación)` }))} />
      ),
    },
    { title: 'Resultado', key: 'r', width: 200, render: (_: unknown, f) => f.resultado && <Typography.Text type={f.resultado.ok ? 'success' : 'danger'} style={{ width: 200 }} ellipsis={{ tooltip: f.resultado.texto }}>{f.resultado.texto}</Typography.Text> },
  ];
  return (
    <Modal open={!!mes} title={mes && `Facturar los pagos de ${mes}`} width={1040} destroyOnHidden closable={!emitiendo} keyboard={!emitiendo} maskClosable={false}
      okText={emitido && !marcadas.length ? 'Cerrar' : `Emitir ${marcadas.length} ${marcadas.length === 1 ? 'factura' : 'facturas'}`} cancelText="Cancelar"
      onOk={emitido && !marcadas.length ? () => alCerrar(true) : emitir} onCancel={() => { if (!emitiendo) alCerrar(emitido); }} confirmLoading={emitiendo}
      okButtonProps={{ disabled: !emitido && !marcadas.length }} cancelButtonProps={{ disabled: emitiendo }}>
      <dl className="ficha">
        <dt>Mes</dt><dd><b>{mes}</b></dd>
        <dt>Emisor</dt>
        <dd>
          <Select size="small" style={{ width: 220 }} value={emisorId} onChange={setEmisorId} disabled={emitiendo || emitido} placeholder="Quién factura"
            options={emisores.map((e) => ({ value: e.id, label: e.ambiente === 'produccion' ? e.nombre : `${e.nombre} (homologación)` }))} />
          {!emisores.length && <Typography.Text type="secondary"> Ningún emisor tiene el certificado cargado (Hornera → Emisores).</Typography.Text>}
        </dd>
      </dl>
      <Typography.Text strong>Pagos sin factura</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
        La parte de los honorarios de cada pago, como en "Facturar este pago". Los que pasan los honorarios del mes quedan sin marcar.
      </Typography.Paragraph>
      <Table<FilaLote> size="small" pagination={false} rowKey="pagoId" loading={!!emisorId && !filas} dataSource={filas} columns={columnas}
        locale={{ emptyText: 'No quedan pagos para facturar con este emisor.' }} style={{ marginBottom: 12 }} />
      {conLote.length > 0 && (
        <>
          <Typography.Text strong>Tope del monotributo</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
            Lo facturado en {anio()} con las facturas marcadas sumadas. Avisa, no impide emitir.
          </Typography.Paragraph>
          <dl className="ficha">
            {conLote.map(({ e, total }) => <Fragment key={e.id}><dt>{e.nombre}</dt><dd><BarraTope facturado={total} tope={e.tope!} /></dd></Fragment>)}
          </dl>
        </>
      )}
      {excluidos.length > 0 && (
        <>
          <Typography.Text strong>Quedan afuera</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>Se facturan de a uno desde su pago, una vez resuelto el motivo.</Typography.Paragraph>
          <Table size="small" pagination={false} rowKey="pagoId" dataSource={excluidos} style={{ marginBottom: 12 }} columns={[
            { title: 'Depto', dataIndex: 'codigo', render: (v: string) => <b>{v}</b> },
            { title: 'Propietario', dataIndex: 'propietario' },
            { title: 'Motivo', dataIndex: 'motivo' },
          ]} />
        </>
      )}
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

// Cuenta de Gmail y texto de los mails a propietarios (plan 084). Se guarda solo en la PC servidor (403 desde una terminal).
interface CuentaMail { usuario: string | null; asunto: string; cuerpo: string }
export function FormCuentaMail({ abierto, alCerrar }: { abierto: boolean; alCerrar: (guardado: boolean) => void }) {
  const [form] = Form.useForm();
  const [cuenta, setCuenta] = useState<CuentaMail>();
  const [error, setError] = useState<string>();
  const [aviso, setAviso] = useState<string>();
  const [probando, setProbando] = useState(false);
  const msj = (e: unknown) => (e instanceof Error ? e.message : String(e));
  useEffect(() => {
    if (!abierto) return;
    setError(undefined); setAviso(undefined);
    get<CuentaMail>('mails/cuenta').then((c) => { setCuenta(c); form.setFieldsValue({ usuario: c.usuario ?? '', clave: '', asunto: c.asunto, cuerpo: c.cuerpo }); }, (e) => setError(msj(e)));
  }, [abierto]);
  const guardar = async () => {
    const v = await form.validateFields();
    setError(undefined);
    try {
      const c = await enviar<CuentaMail>('mails/cuenta', 'PUT', v);
      setCuenta(c); form.setFieldValue('clave', '');
      return true;
    } catch (e) { setError(msj(e)); return false; }
  };
  const probar = async () => {
    if (!(await guardar())) return;
    setProbando(true); setAviso(undefined);
    try {
      await enviar('mails/probar', 'POST', {});
      setAviso(`Listo: revisá la bandeja de ${form.getFieldValue('usuario')}.`);
    } catch (e) { setError(msj(e)); } finally { setProbando(false); }
  };
  return (
    <Modal open={abierto} title="Cuenta de Gmail para los mails" okText="Guardar" cancelText="Cancelar" width={560} destroyOnHidden
      onOk={async () => { if (await guardar()) alCerrar(true); }} onCancel={() => alCerrar(false)}>
      <Form form={form} layout="vertical">
        <Typography.Text strong>Cuenta</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          Los mails salen de esta cuenta y quedan en sus Enviados. Gmail pide una contraseña de aplicación (no la de siempre): se crea en
          myaccount.google.com/apppasswords, con la verificación en dos pasos activada.
        </Typography.Paragraph>
        <Form.Item label="Mail" name="usuario" rules={[{ required: true, message: 'Falta el mail' }]}><Input placeholder="oficina@gmail.com" /></Form.Item>
        <Form.Item label="Contraseña de aplicación" name="clave" extra={cuenta?.usuario ? 'Vacía = queda la que está guardada.' : '16 letras; se guarda cifrada en esta PC.'}
          rules={[{ required: !cuenta?.usuario, message: 'Falta la contraseña de aplicación' }]}>
          <Input.Password placeholder="abcd efgh ijkl mnop" autoComplete="new-password" />
        </Form.Item>
        <Typography.Text strong>Texto del mail</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          {'{nombre}'} se cambia por el nombre del propietario, {'{mes}'} por el mes ("mayo 2026") y {'{adjuntos}'} por lo que va adjunto
          ("la liquidación y la factura"). Vacío = el texto de siempre.
        </Typography.Paragraph>
        <Form.Item label="Asunto" name="asunto"><Input /></Form.Item>
        <Form.Item label="Cuerpo" name="cuerpo"><Input.TextArea rows={7} /></Form.Item>
        <Button onClick={probar} loading={probando}>Guardar y mandarme una prueba</Button>
      </Form>
      {aviso && <Alert type="success" showIcon title={aviso} style={{ marginTop: 12 }} />}
      {error && <Alert type="error" showIcon title={error} style={{ marginTop: 12 }} />}
    </Modal>
  );
}

// Mandar por mail la liquidación, la factura y los comprobantes de transferencia de cada propietario (planes 084 y 091). De a uno, como el lote de facturas;
// cuenta rechazada o sin conexión (502, o sin respuesta del servidor) corta: el resto fallaría igual.
type FilaMail = AEnviar['incluidos'][number] & { marcada: boolean; resultado?: { ok: boolean; texto: string } };
export function FormLoteMails({ mes, alCerrar }: { mes?: string; alCerrar: () => void }) {
  const [filas, setFilas] = useState<FilaMail[]>();
  const [excluidos, setExcluidos] = useState<AEnviar['excluidos']>([]);
  const [cuenta, setCuenta] = useState<string | null>();
  const [editarCuenta, setEditarCuenta] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string>();
  const cargarCuenta = () => get<CuentaMail>('mails/cuenta').then((c) => { setCuenta(c.usuario); return c.usuario; }, (e) => { setError(String(e)); return null; });
  useEffect(() => {
    if (!mes) return;
    setError(undefined); setFilas(undefined); setCuenta(undefined);
    // Sin cuenta, la ventana de la cuenta se abre sola al entrar, una vez: cancelada, queda el lote sin poder enviar.
    cargarCuenta().then((u) => { if (!u) setEditarCuenta(true); });
    get<AEnviar>(`mails/a-enviar?mes=${mes}`).then((l) => {
      setFilas(l.incluidos.map((x) => ({ ...x, marcada: !x.enviado || x.nuevos })));
      setExcluidos(l.excluidos);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [mes]);
  const cambiar = (id: number, c: Partial<FilaMail>) => setFilas((fs) => fs?.map((f) => (f.propietarioId === id ? { ...f, ...c } : f)));
  const marcadas = (filas ?? []).filter((f) => f.marcada && !f.resultado?.ok);
  const hecho = !!filas?.some((f) => f.resultado);
  const mandar = async () => {
    setError(undefined); setEnviando(true);
    let ok = 0;
    for (const f of marcadas) {
      try {
        await enviar('mails/enviar', 'POST', { mes, propietario_id: f.propietarioId });
        cambiar(f.propietarioId, { marcada: false, resultado: { ok: true, texto: 'enviado' } });
        ok++;
      } catch (e) {
        const { status } = e as { status?: number };
        cambiar(f.propietarioId, { resultado: { ok: false, texto: (e as Error).message } });
        if (!status || status === 502) {
          setError(`${(e as Error).message} Se enviaron ${ok} de ${marcadas.length}; lo que falta se manda después desde acá.`);
          break;
        }
      }
    }
    setEnviando(false);
  };
  const columnas: TableColumnsType<FilaMail> = [
    { title: '', key: 'm', width: 32, render: (_: unknown, f) => <Checkbox checked={f.marcada} disabled={enviando || !!f.resultado?.ok} onChange={(e) => cambiar(f.propietarioId, { marcada: e.target.checked })} /> },
    { title: 'Propietario', dataIndex: 'propietario', width: 180, ellipsis: true },
    { title: 'Mails', dataIndex: 'mails', ellipsis: true },
    {
      title: 'Adjuntos', key: 'adj', width: 230, render: (_: unknown, f) => (
        <Space size={4} wrap>
          {f.deptos.map((d) => <Tag key={d}>{d}</Tag>)}
          {f.facturas.map((x) => <Tag key={x.id} color="blue">Factura {x.numero}</Tag>)}
          {f.comprobantes.length > 0 && <Tag color="purple" title={f.comprobantes.map((c) => c.nombre).join('\n')}>
            {f.comprobantes.length} {f.comprobantes.length === 1 ? 'comprobante' : 'comprobantes'}</Tag>}
          {f.aviso && <Typography.Text type="warning">{f.aviso}</Typography.Text>}
          {f.sinComprobante > 0 && <Typography.Text type="warning">{f.sinComprobante === 1 ? '1 transferencia sin comprobante' : `${f.sinComprobante} transferencias sin comprobante`}</Typography.Text>}
        </Space>
      ),
    },
    {
      title: 'Resultado', key: 'r', width: 200, render: (_: unknown, f) => f.resultado
        ? <Typography.Text type={f.resultado.ok ? 'success' : 'danger'} style={{ width: 200 }} ellipsis={{ tooltip: f.resultado.texto }}>{f.resultado.texto}</Typography.Text>
        : f.enviado && <Typography.Text type="secondary">enviado el {fecha(f.enviado.slice(0, 10))}{f.nuevos && ' · comprobantes nuevos'}</Typography.Text>,
    },
  ];
  return (
    <Modal open={!!mes} title={mes && `Mandar por mail las liquidaciones de ${mes}`} width={1040} destroyOnHidden closable={!enviando} keyboard={!enviando} maskClosable={false}
      okText={hecho && !marcadas.length ? 'Cerrar' : `Enviar ${marcadas.length} ${marcadas.length === 1 ? 'mail' : 'mails'}`} cancelText="Cancelar"
      onOk={hecho && !marcadas.length ? alCerrar : mandar} onCancel={() => { if (!enviando) alCerrar(); }} confirmLoading={enviando}
      okButtonProps={{ disabled: !cuenta || (!hecho && !marcadas.length) }} cancelButtonProps={{ disabled: enviando }}>
      <dl className="ficha">
        <dt>Mes</dt><dd><b>{mes}</b></dd>
        <dt>Sale de</dt>
        <dd>{cuenta ? <b>{cuenta}</b> : <Typography.Text type="secondary">sin cuenta cargada</Typography.Text>}{' '}
          <Button size="small" type="link" disabled={enviando} onClick={() => setEditarCuenta(true)}>Cuenta y texto del mail</Button></dd>
      </dl>
      <Typography.Text strong>Propietarios</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
        Un mail a cada uno, a todos sus mails, con la liquidación de cada depto, las facturas y los comprobantes de transferencia del mes.
        Los que ya recibieron el mail quedan sin marcar, salvo que se les haya sumado un comprobante después.
      </Typography.Paragraph>
      <Table<FilaMail> size="small" pagination={false} rowKey="propietarioId" loading={!filas} dataSource={filas} columns={columnas}
        locale={{ emptyText: 'Este mes no tiene liquidaciones cerradas.' }} style={{ marginBottom: 12 }} />
      {excluidos.length > 0 && (
        <>
          <Typography.Text strong>Quedan afuera</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>Se mandan desde acá una vez resuelto el motivo.</Typography.Paragraph>
          <Table size="small" pagination={false} rowKey="propietarioId" dataSource={excluidos} style={{ marginBottom: 12 }} columns={[
            { title: 'Propietario', dataIndex: 'propietario' },
            { title: 'Motivo', dataIndex: 'motivo' },
          ]} />
        </>
      )}
      {error && <Alert type="error" showIcon title={error} />}
      <FormCuentaMail abierto={editarCuenta} alCerrar={() => { setEditarCuenta(false); cargarCuenta(); }} />
    </Modal>
  );
}

// Factura de un pago anulado que sigue vigente: la anula una nota de crédito (plan 031).
export type FacturaNC = Pick<FacturaDePago, 'id' | 'punto_venta' | 'importe' | 'ambiente' | 'emisor'> & { numero: number };

// `libre`: la de una factura libre (plan 095), que no tiene pago ni depto.
export function FormNotaCredito({ nc, alCerrar }: { nc?: { factura: FacturaNC; codigo: string; libre?: boolean }; alCerrar: (cambio: boolean) => void }) {
  const [error, setError] = useState<string>();
  const [revisar, setRevisar] = useState(false);
  const [intento, setIntento] = useState(false);
  const [emitiendo, setEmitiendo] = useState(false);
  useEffect(() => { if (nc) { setError(undefined); setRevisar(false); setIntento(false); } }, [nc]);
  const emitir = async () => {
    setEmitiendo(true);
    try {
      await enviar(`comprobantes/${nc!.factura.id}/nota-credito`, 'POST', { revisado: revisar });
      alCerrar(true);
    } catch (e) {
      setIntento(true);
      setRevisar(!!(e as { cuerpo?: { revisar?: number } }).cuerpo?.revisar);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setEmitiendo(false);
    }
  };
  const f = nc?.factura;
  return (
    <Modal open={!!nc} title={f && `Nota de crédito de la factura ${numeroCbte(f.punto_venta, f.numero)}`} okText={revisar ? 'Ya lo revisé: emitir igual' : 'Emitir nota de crédito'}
      cancelText="Ahora no" onOk={emitir} onCancel={() => alCerrar(intento)} width={560} confirmLoading={emitiendo} destroyOnHidden>
      {nc && f && (
        <dl className="ficha">
          <dt>{nc.libre ? 'Receptor' : 'Depto'}</dt><dd><b>{nc.codigo}</b></dd>
          <dt>Factura</dt><dd><b>{numeroCbte(f.punto_venta, f.numero)}</b> · {f.emisor}{f.ambiente === 'homologacion' && <> <Tag>homologación</Tag></>}</dd>
          <dt>Importe</dt><dd><Typography.Text strong style={{ fontSize: 18 }}>{pesos(f.importe)}</Typography.Text></dd>
        </dl>
      )}
      <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
        {nc?.libre ? 'La nota de crédito anula la factura entera, por el mismo importe y receptor. Para corregirla, después se hace otra factura.'
          : 'El pago se anuló pero la factura sigue vigente en ARCA. La nota de crédito la anula por el mismo importe y período. '
            + 'Si se saltea, el pago queda marcado "pago anulado, factura vigente" hasta emitirla.'}
      </Typography.Paragraph>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export function EstadoFactura({ f, externa, anulado, alFacturar, alAnularFactura, alPdf }: {
  f?: FacturaDePago | null; externa?: FacturaExterna | null; anulado?: boolean; alFacturar: () => void; alAnularFactura: () => void; alPdf?: () => void;
}) {
  const pdf = alPdf && f?.estado === 'aprobado' && <Button size="small" onClick={alPdf}>PDF</Button>;
  if (anulado && f?.estado === 'aprobado') {
    return (
      <Space size="small">
        <Tag color="orange">pago anulado, factura vigente</Tag>
        {f.nc_motivo && <Typography.Text type="danger" ellipsis={{ tooltip: f.nc_motivo }} style={{ maxWidth: 240 }}>{f.nc_motivo}</Typography.Text>}
        <Button size="small" onClick={alAnularFactura}>Emitir nota de crédito</Button>
        {pdf}
      </Space>
    );
  }
  if (anulado) return null;
  if (externa) return <Tag color="green" title={`Hecha por fuera de Hornera por ${externa.emisor}`}>por fuera n.º {numeroCbte(externa.punto_venta, externa.numero)}</Tag>;
  if (f?.estado === 'aprobado' && f.ambiente === 'produccion') return <Space size="small"><Tag color="green">emitida n.º {numeroCbte(f.punto_venta, f.numero!)}</Tag>{pdf}</Space>;
  return (
    <Space size="small">
      {!f ? <Tag color="orange">pendiente</Tag>
        : f.estado === 'aprobado' ? <Tag title="Emitida en homologación: no vale fiscalmente">prueba n.º {numeroCbte(f.punto_venta, f.numero!)}</Tag>
          : <Typography.Text type="danger" ellipsis={{ tooltip: f.motivo }} style={{ maxWidth: 320 }}><Tag color="red">rechazada</Tag>{f.motivo}</Typography.Text>}
      {pdf}
      <Button size="small" onClick={alFacturar}>{f?.estado === 'rechazado' ? 'Reintentar' : 'Facturar'}</Button>
    </Space>
  );
}

// Un adelanto (pre-liquidación) cargado desde Transferencias en el mes abierto (plan 091): el mismo movimiento que en Movimientos.
export function FormAdelanto({ d, mes, cuentas, delMes, alCerrar }: {
  d?: AdelantosDepto; mes: string; cuentas: Cuenta[]; delMes?: Adjunto[]; alCerrar: (guardado: boolean) => void;
}) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  const [adjuntos, setAdjuntos] = useState<Adjunto[]>([]);
  const moneda = Form.useWatch('moneda', form) as 'ARS' | 'USD' | undefined;
  useEffect(() => {
    if (d) { setError(undefined); setAdjuntos([]); form.setFieldsValue({ fecha: fechaPorDefecto(mes), moneda: d.moneda, importe: null, cuenta_id: null, detalle: 'Adelanto' }); }
  }, [d, mes, form]);
  const [guardar, guardando] = useUnaVez(async () => {
    const v = await form.validateFields();
    const importe = -Math.round(v.importe * 100);
    try {
      await enviar('movimientos', 'POST', {
        mes, fecha: v.fecha, depto: d!.codigo, tipo: 'pre_liquidacion', concepto: null, detalle: v.detalle || null,
        importe_ars: v.moneda === 'ARS' ? importe : 0, importe_usd: v.moneda === 'USD' ? importe : 0, cuenta_id: v.cuenta_id ?? null,
        adjuntos: adjuntos.map((a) => a.id),
      });
      alCerrar(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  });
  return (
    <Modal open={!!d} title={d && `Adelanto a ${d.propietario} por ${d.codigo}`} okText="Cargar adelanto" cancelText="Cancelar" onOk={guardar}
      confirmLoading={guardando} onCancel={() => alCerrar(false)} width={560} destroyOnHidden>
      {d && (
        <dl className="ficha">
          <dt>Propietario</dt><dd><b>{d.propietario}</b></dd>
          <dt>CBU/CVU</dt>
          <dd>{d.esHornera ? <Tag>Nosotros</Tag> : d.cbu ? <Typography.Text copyable code>{d.cbu}</Typography.Text> : <Tag color="orange">no informado</Tag>}</dd>
          <dt>Mes</dt><dd><b>{mes}</b> · se descuenta en su liquidación</dd>
        </dl>
      )}
      <Form form={form} layout="vertical">
        <Space wrap align="start" size="middle">
          <Form.Item label="Fecha" name="fecha" rules={[{ required: true, message: 'Falta la fecha' }]}><Input type="date" style={{ width: 170 }} /></Form.Item>
          <Form.Item label="Moneda" name="moneda"><Radio.Group optionType="button" options={['ARS', 'USD']} onChange={() => form.setFieldValue('cuenta_id', null)} /></Form.Item>
          <Form.Item label="Importe" name="importe" rules={[{ required: true, message: 'Falta el importe' }, { type: 'number', min: 0.01, message: 'Mayor que 0' }]}>
            <InputNumber {...entradaPlata} prefix={simbolo(moneda)} style={{ width: 200 }} />
          </Form.Item>
        </Space>
        <Form.Item label="Sale de la cuenta" name="cuenta_id" extra={`Solo cuentas en ${moneda ?? ''}. Vacío si no sale de una cuenta.`}>
          <Select allowClear placeholder="Sin cuenta" options={cuentas.filter((c) => c.activo && c.moneda === moneda).map((c) => ({ value: c.id, label: c.nombre }))} />
        </Form.Item>
        <Form.Item label="Detalle" name="detalle"><Input /></Form.Item>
        <Form.Item label="Comprobantes de la transferencia" extra="Opcional: se pueden sumar después. Van en el mail del mes al propietario.">
          <ElegirAdjuntos valor={adjuntos} onChange={setAdjuntos} delMes={delMes} alError={setError} />
        </Form.Item>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

// Pagos y adelantos de un depto en el mes, juntos y por fecha.
type MovDepto = {
  id: number; tipo: 'Adelanto' | 'Pago'; fecha: string; importe: number; moneda: 'ARS' | 'USD'; cuenta: string | null; anulado?: boolean;
  adjuntos: Adjunto[]; pago?: Transferencia['pagos'][number];
};
const movsDe = (d: { moneda: 'ARS' | 'USD'; adelantos: Adelanto[]; pagos?: Transferencia['pagos'] }): MovDepto[] => [
  ...d.adelantos.map((a) => ({ ...a, tipo: 'Adelanto' as const })),
  ...(d.pagos ?? []).map((p) => ({ ...p, tipo: 'Pago' as const, moneda: d.moneda, pago: p })),
].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id);

export function Transferencias() {
  const [periodos, setPeriodos] = useState<Periodo[]>([]);
  const [mes, setMes] = useState<string>();
  mesVisto.valor = mes ?? ''; // para el asistente
  const [filas, setFilas] = useState<Transferencia[]>();
  const [abiertos, setAbiertos] = useState<AdelantosDepto[]>(); // el mes abierto: solo adelantos (plan 091)
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [pagando, setPagando] = useState<Transferencia>();
  const [adelantando, setAdelantando] = useState<AdelantosDepto>();
  const [saldando, setSaldando] = useState<Saldar>();
  const [facturando, setFacturando] = useState<AFacturar>();
  const [nc, setNc] = useState<{ factura: FacturaNC; codigo: string }>();
  const [lote, setLote] = useState<string>();
  const [loteMails, setLoteMails] = useState<string>();
  const [adjuntando, setAdjuntando] = useState<{ m: AAdjuntar; propietarioId: number }>();
  const [soloPendientes, setSoloPendientes] = useState(false);
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const abierto = periodos.find((p) => p.mes === mes)?.estado === 'abierto';

  useEffect(() => {
    get<Periodo[]>('periodos').then((ps) => {
      setPeriodos(ps.filter((p) => p.estado === 'cerrado' || p.estado === 'abierto'));
      setMes((ps.find((p) => p.estado === 'cerrado') ?? ps.find((p) => p.estado === 'abierto'))?.mes);
    }, (e) => setError(String(e)));
    get<Cuenta[]>('cuentas').then(setCuentas, (e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!mes) return;
    if (abierto) get<AdelantosDepto[]>(`transferencias/adelantos?mes=${mes}`).then((a) => { setAbiertos(a); setFilas(undefined); }, (e) => setError(String(e)));
    else get<Transferencia[]>(`transferencias?mes=${mes}`).then((f) => { setFilas(f); setAbiertos(undefined); }, (e) => setError(String(e)));
  }, [mes, abierto, version]);

  const anular = async (id: number, codigo: string) => {
    try {
      const { facturaVigente } = await enviar<{ facturaVigente: FacturaNC | null }>(`movimientos/${id}/anular`, 'POST', {});
      if (facturaVigente) setNc({ factura: facturaVigente, codigo });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const pdfFactura = async (id: number) => setError(await descargarPdfComprobante(id));
  const desmarcar = async (id: number) => {
    try {
      await enviar(`liquidaciones/${id}/saldado-fuera`, 'DELETE', {});
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const exportar = async () => {
    const r = await red(`/api/transferencias/excel?mes=${mes}`).catch((e: Error) => { setError(e.message); return null; });
    if (!r) return;
    if (!r.ok) { setError((await r.json().catch(() => null))?.error ?? `No se pudo exportar (HTTP ${r.status}).`); return; }
    const enlace = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await r.blob()), download: `transferencias-${mes}.xlsx` });
    enlace.click();
    URL.revokeObjectURL(enlace.href);
  };

  // Los comprobantes ya subidos del propietario en el mes: los de los pagos y adelantos de todos sus deptos.
  const delMes = (propietarioId?: number) => {
    const vistos = new Map<number, Adjunto>();
    for (const d of [...(filas ?? []), ...(abiertos ?? [])]) {
      if (d.propietarioId === propietarioId) for (const m of movsDe(d)) for (const a of m.adjuntos) vistos.set(a.id, a);
    }
    return [...vistos.values()];
  };
  // La tabla desplegada de un depto: sus adelantos y pagos, con sus comprobantes. Un adelanto se anula solo con el mes abierto.
  const detalle = (d: { codigo: string; propietario: string; propietarioId: number; esHornera: boolean; moneda: 'ARS' | 'USD'; adelantos: Adelanto[]; pagos?: Transferencia['pagos'] }) => (
    <Table<MovDepto> size="small" pagination={false} rowKey="id" dataSource={movsDe(d)} columns={[
      { title: 'Tipo', dataIndex: 'tipo', render: (v: string) => <Tag color={v === 'Pago' ? 'blue' : 'purple'}>{v}</Tag> },
      { title: 'Fecha', dataIndex: 'fecha', render: (v: string, m) => (m.anulado ? <Typography.Text delete>{v}</Typography.Text> : v) },
      { title: 'Importe', dataIndex: 'importe', ...derecha, render: (v: number, m) => (m.anulado ? <Typography.Text delete>{pesos(v, m.moneda)}</Typography.Text> : pesos(v, m.moneda)) },
      { title: 'Cuenta', dataIndex: 'cuenta' },
      {
        title: 'Comprobantes', key: 'adjuntos', render: (_: unknown, m) => (
          <Space size={4}>
            {m.adjuntos.length ? <Clips adjuntos={m.adjuntos} /> : !m.anulado && <Tag color="orange">sin comprobante</Tag>}
            <Button size="small" type="link" onClick={() => setAdjuntando({ propietarioId: d.propietarioId,
              m: { id: m.id, tipo: m.tipo, codigo: d.codigo, quien: d.propietario, fecha: m.fecha, importe: pesos(m.importe, m.moneda), adjuntos: m.adjuntos } })}>
              {m.adjuntos.length ? 'Cambiar' : 'Adjuntar'}
            </Button>
          </Space>
        ),
      },
      ...(!d.pagos?.length ? [] : [{
        title: 'Factura', key: 'factura', render: (_: unknown, { pago: p }: MovDepto) => p && !d.esHornera && (
          <EstadoFactura f={p.factura} externa={p.externa} anulado={p.anulado} alFacturar={() => setFacturando({ pagoId: p.id, codigo: d.codigo, moneda: d.moneda })}
            alAnularFactura={() => setNc({ factura: p.factura as FacturaNC, codigo: d.codigo })} alPdf={() => pdfFactura(p.factura!.id)} />
        ),
      }]),
      {
        title: '', key: 'anular', ...derecha, render: (_: unknown, m) => (m.anulado ? <Tag>anulado</Tag> : (m.pago || abierto) &&
          <Popconfirm title={`El ${m.tipo.toLowerCase()} queda anulado (no se borra).`} okText="Anular" cancelText="No" onConfirm={() => anular(m.id, d.codigo)}>
            <Button size="small" danger>Anular</Button>
          </Popconfirm>
        ),
      },
    ]} />
  );
  const cbu = (d: { esHornera: boolean; cbu: string | null }) => (d.esHornera ? <Tag>Nosotros</Tag> : d.cbu ?? <Tag color="orange">no informado</Tag>);
  const columnas: Columna<Transferencia>[] = [
    { title: 'Depto', dataIndex: 'codigo', width: 70, filtrar: true, render: (v: string) => <b>{v}</b> },
    { title: 'Propietario', dataIndex: 'propietario', ellipsis: true, filtrar: true },
    { title: 'CBU/CVU', key: 'cbu', render: (_: unknown, t) => cbu(t) },
    { title: 'Saldo', dataIndex: 'saldo', ...derecha, render: (_: unknown, t) => <Typography.Text type={t.saldo < 0 ? 'danger' : undefined}>{pesos(t.saldo, t.moneda)}</Typography.Text> },
    { title: 'Pagado', dataIndex: 'pagado', ...derecha, render: (_: unknown, t) => (t.pagado ? pesos(t.pagado, t.moneda) : '') },
    { title: 'Comprobantes', key: 'adjuntos', render: (_: unknown, t) => <EstadoAdjuntos movs={movsDe(t)} /> },
    {
      title: 'Pendiente', dataIndex: 'pendiente', ...derecha,
      render: (_: unknown, t) => (t.saldadoFuera ? <TagSaldado s={t.saldadoFuera} />
        : t.saldo < 0 ? <Tag color="red">debe</Tag> : t.pendiente === 0 ? <Tag color="green">pagado</Tag>
        : t.arrastradoA ? <Tag title="El saldo quedó como saldo anterior del mes siguiente, ya cerrado">pasó a {t.arrastradoA}</Tag> : <b>{pesos(t.pendiente, t.moneda)}</b>),
    },
    {
      title: '', key: 'pagar', ...derecha, render: (_: unknown, t) => !t.arrastradoA && (
        <AccionesDeuda t={t} pagar={() => setPagando(t)} saldar={() => setSaldando({ t })} desmarcar={() => desmarcar(t.liquidacionId)} />
      ),
    },
  ];
  const sumaAdelantos = (d: AdelantosDepto, moneda: 'ARS' | 'USD') => d.adelantos.filter((a) => a.moneda === moneda).reduce((s, a) => s + a.importe, 0);
  const columnasAbierto: Columna<AdelantosDepto>[] = [
    { title: 'Depto', dataIndex: 'codigo', width: 70, filtrar: true, render: (v: string) => <b>{v}</b> },
    { title: 'Propietario', dataIndex: 'propietario', ellipsis: true, filtrar: true },
    { title: 'CBU/CVU', key: 'cbu', render: (_: unknown, d) => cbu(d) },
    {
      title: 'Adelantos', key: 'adelantos', ...derecha, render: (_: unknown, d) => (['ARS', 'USD'] as const).filter((m) => sumaAdelantos(d, m))
        .map((m) => <div key={m}>{pesos(sumaAdelantos(d, m), m)}</div>),
    },
    { title: 'Comprobantes', key: 'adjuntos', render: (_: unknown, d) => <EstadoAdjuntos movs={d.adelantos} /> },
    { title: '', key: 'cargar', ...derecha, render: (_: unknown, d) => <Button size="small" onClick={() => setAdelantando(d)}>Cargar adelanto</Button> },
  ];
  const aPagar = (filas ?? []).filter((t) => t.pendiente > 0 && !t.arrastradoA);
  const totales = (moneda: 'ARS' | 'USD') => aPagar.filter((t) => t.moneda === moneda).reduce((s, t) => s + t.pendiente, 0);
  const recargar = (guardado: boolean) => { if (guardado) setVersion((v) => v + 1); };

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap size="large">
          <Select style={{ width: 180 }} value={mes} onChange={setMes} placeholder="Mes"
            options={periodos.map((p) => ({ value: p.mes, label: p.estado === 'abierto' ? `${p.mes} · abierto` : p.mes }))} />
          {abierto ? (
            <Typography.Text type="secondary">Mes abierto: acá se cargan los adelantos. Lo que se le paga a cada uno sale al cerrar el mes en Liquidación.</Typography.Text>
          ) : (
            <>
              <Button disabled={!mes} onClick={exportar}>Exportar a Excel</Button>
              <Button disabled={!mes} onClick={() => setLote(mes)}>Facturar pagos del mes</Button>
              <Button disabled={!mes} onClick={() => setLoteMails(mes)}>Enviar por mail</Button>
              <Space><Switch size="small" checked={soloPendientes} onChange={setSoloPendientes} /> Solo pendientes</Space>
              {filas && <Typography.Text>Pendiente: <b>{pesos(totales('ARS'))}</b> · <b>{pesos(totales('USD'), 'USD')}</b> ({aPagar.length} deptos)</Typography.Text>}
              {mes && <Button onClick={() => setSaldando({ hasta: mes, cantidad: (filas ?? []).filter(saldable).length })}>Saldar por fuera hasta {mes}</Button>}
            </>
          )}
        </Space>
      </Card>
      {!periodos.length && !error && <Alert type="info" showIcon title="No hay meses: se crean al traer el mes de Stays o importar el Excel." />}
      {error && <Alert type="error" showIcon closable title={error} onClose={() => setError(undefined)} />}
      {abierto ? (
        <Table<AdelantosDepto> rowKey="deptoId" size="small" pagination={false} sticky scroll={{ x: 'max-content' }} loading={!abiertos}
          dataSource={abiertos} columns={excel(columnasAbierto, abiertos)}
          expandable={{ rowExpandable: (d) => d.adelantos.length > 0, expandedRowRender: detalle }} />
      ) : (
        <Table<Transferencia> rowKey="liquidacionId" size="small" pagination={false} sticky scroll={{ x: 'max-content' }} loading={!!mes && !filas}
          dataSource={soloPendientes ? aPagar : filas} columns={excel(columnas, filas)}
          expandable={{ rowExpandable: (t) => t.pagos.length + t.adelantos.length > 0, expandedRowRender: detalle }} />
      )}
      <FormPago t={pagando} fecha={periodos.find((p) => p.mes === mes)?.fecha_pago ?? ''} cuentas={cuentas} delMes={delMes(pagando?.propietarioId)}
        alCerrar={(guardado, pagoId) => {
          if (pagoId && pagando && !pagando.esHornera) setFacturando({ pagoId, codigo: pagando.codigo, moneda: pagando.moneda });  // ofrece la factura del pago
          setPagando(undefined);
          recargar(guardado);
        }} />
      <FormAdelanto d={adelantando} mes={mes ?? ''} cuentas={cuentas} delMes={delMes(adelantando?.propietarioId)} alCerrar={(guardado) => { setAdelantando(undefined); recargar(guardado); }} />
      <FormAdjuntos m={adjuntando?.m} delMes={delMes(adjuntando?.propietarioId)} alCerrar={(guardado) => { setAdjuntando(undefined); recargar(guardado); }} />
      <FormSaldado s={saldando} alCerrar={(guardado) => { setSaldando(undefined); recargar(guardado); }} />
      <FormFactura a={facturando} alCerrar={(cambio) => { setFacturando(undefined); recargar(cambio); }} />
      <FormLoteMails mes={loteMails} alCerrar={() => setLoteMails(undefined)} />
      <FormLoteFacturas mes={lote} alCerrar={(cambio) => { setLote(undefined); recargar(cambio); }} />
      <FormNotaCredito nc={nc} alCerrar={(cambio) => { setNc(undefined); recargar(cambio); }} />
    </Space>
  );
}

// Comprobantes de un depto en el mes: los clips de sus pagos, o el aviso de cuántos no tienen (solo una marca, plan 091).
export function EstadoAdjuntos({ movs }: { movs: { anulado?: boolean; adjuntos: Adjunto[] }[] }) {
  const vigentes = movs.filter((m) => !m.anulado);
  const faltan = vigentes.filter((m) => !m.adjuntos.length).length;
  const todos = [...new Map(vigentes.flatMap((m) => m.adjuntos).map((a) => [a.id, a])).values()];
  return <><Clips adjuntos={todos} />{faltan > 0 && <Tag color="orange">{faltan === 1 ? 'falta 1' : `faltan ${faltan}`}</Tag>}</>;
}

// Lo que se puede saldar por fuera: algo pendiente (o que debe), sin marcar y sin haber pasado al mes siguiente.
const saldable = (t: { pendiente: number; arrastradoA: string | null; saldadoFuera: Transferencia['saldadoFuera'] }) =>
  t.pendiente !== 0 && !t.arrastradoA && !t.saldadoFuera;

export const TagSaldado = ({ s }: { s: NonNullable<Transferencia['saldadoFuera']> }) => (
  <Tag color="cyan" title={`Saldado por fuera el ${s.fecha}${s.nota ? `: ${s.nota}` : ''}`}>saldado por fuera</Tag>
);

// Botones de una deuda de un mes cerrado: pagar, saldar por fuera o desmarcar lo saldado.
export function AccionesDeuda({ t, pagar, saldar, desmarcar }: {
  t: { pendiente: number; arrastradoA: string | null; saldadoFuera: Transferencia['saldadoFuera'] };
  pagar: () => void; saldar: () => void; desmarcar: () => void;
}) {
  if (t.saldadoFuera) {
    return (
      <Popconfirm title="Vuelve a figurar como pendiente y a pasar al mes siguiente." okText="Desmarcar" cancelText="No" onConfirm={desmarcar}>
        <Button size="small">Desmarcar</Button>
      </Popconfirm>
    );
  }
  if (!saldable(t)) return null;
  return (
    // Uno arriba del otro: lado a lado no entran en el historial de Deptos y Propietarios.
    <Space orientation="vertical" size={4} align="end">
      {t.pendiente > 0 && <Button size="small" type="primary" onClick={pagar}>Marcar pagado</Button>}
      <Button size="small" onClick={saldar}>Saldado por fuera</Button>
    </Space>
  );
}
