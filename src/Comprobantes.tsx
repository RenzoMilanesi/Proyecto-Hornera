// Facturas y notas de crédito emitidas desde Hornera, por mes de emisión (plan 035): las aprobadas y los
// rechazos pendientes. Los de homologación solo llegan con la app sin instalar (lo filtra el servidor).
// La vista "En ARCA" muestra lo importado de Mis Comprobantes, también lo hecho por fuera (plan 036).
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Drawer, Input, Segmented, Space, Table, Tag, Typography } from 'antd';
import { mesVisto } from './Asistente.tsx';
import { excel, type Columna } from './columnas.ts';
import type { FilaComprobante } from '../server/facturacion.ts';
import { descargarPdfComprobante, fechaHora, get, pesos } from './api.ts';
import { EnArca } from './EnArca.tsx';
import { FormFactura, FormNotaCredito, type AFacturar, type FacturaNC } from './Transferencias.tsx';
import { FormFacturaLibre } from './FacturaLibre.tsx';

interface Lista { filas: FilaComprobante[]; totales: { emisor_id: number; emisor: string; neto: number; cantidad: number }[] }
const derecha = { align: 'right' as const, onCell: () => ({ style: { whiteSpace: 'nowrap' as const } }) };
const json = (s: string | null) => {
  if (!s) return '—';
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; }  // el XML de ARCA va tal cual
};

export function Comprobantes() {
  const [mes, setMes] = useState(() => new Date().toLocaleDateString('sv').slice(0, 7));
  mesVisto.valor = mes ?? ''; // para el asistente
  const [vista, setVista] = useState<'hornera' | 'arca'>('hornera');
  const [lista, setLista] = useState<Lista>();
  const [texto, setTexto] = useState('');
  const [facturando, setFacturando] = useState<AFacturar>();
  const [nc, setNc] = useState<{ factura: FacturaNC; codigo: string; libre?: boolean }>();
  const [detalle, setDetalle] = useState<any>();
  const [libre, setLibre] = useState(false);
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setLista(undefined);
    get<Lista>(`comprobantes?mes=${mes}`).then(setLista, (e) => setError(String(e)));
  }, [mes, version]);

  const verDetalle = (id: number) => get(`comprobantes/${id}/detalle`).then(setDetalle, (e) => setError(String(e)));
  const recargar = (cambio: boolean) => { if (cambio) setVersion((v) => v + 1); };

  const t = texto.trim().toLowerCase();
  const visibles = (lista?.filas ?? []).filter((f) => !t || [f.codigo, f.propietario, f.numero, f.descripcion].some((x) => x?.toLowerCase().includes(t)));

  const columnas: Columna<FilaComprobante>[] = [
    { title: 'Fecha', dataIndex: 'fecha', width: 100 },
    {
      title: 'Comprobante', key: 'cbte', filtrar: (f) => (f.estado === 'rechazado' ? 'Rechazado' : f.tipo), render: (_: unknown, f) => (f.estado === 'rechazado'
        ? <Typography.Text type="danger" ellipsis={{ tooltip: f.motivo }} style={{ maxWidth: 320 }}><Tag color="red">rechazada</Tag>{f.tipo} · {f.motivo}</Typography.Text>
        : <span style={{ whiteSpace: 'nowrap' }}>{f.tipo} <b>{f.numero}</b></span>),
    },
    { title: 'Depto', dataIndex: 'codigo', width: 70, filtrar: true, render: (v: string | null) => (v ? <b>{v}</b> : '—') },
    {
      title: 'Receptor', dataIndex: 'propietario', ellipsis: true, filtrar: true,
      // Una factura libre (plan 095) no tiene depto: debajo va lo que se facturó.
      render: (v: string, f) => (f.descripcion ? <>{v}<br /><Typography.Text type="secondary">{f.descripcion}</Typography.Text></> : v),
    },
    { title: 'Emisor', dataIndex: 'emisor', filtrar: true },
    { title: 'Importe', dataIndex: 'importe', ...derecha, render: (v: number, f) => (f.es_nc ? `− ${pesos(v)}` : pesos(v)) },
    { title: 'CAE', dataIndex: 'cae' },
    {
      title: '', key: 'marcas', render: (_: unknown, f) => (
        <Space size={4} wrap>
          {f.anulada_por && <Tag color="orange">anulada por NC {f.anulada_por}</Tag>}
          {f.anula && <Tag>anula FC {f.anula}</Tag>}
          {f.pago_anulado && !f.es_nc && <Tag>pago anulado</Tag>}
          {f.ambiente === 'homologacion' && <Tag title="Emitida en homologación: no vale fiscalmente">prueba</Tag>}
        </Space>
      ),
    },
    {
      title: '', key: 'acciones', ...derecha, render: (_: unknown, f) => (
        <Space size="small">
          {(f.nc_pendiente || f.nc_disponible) && <Button size="small" onClick={() => setNc({ factura: { id: f.id, punto_venta: f.punto_venta, numero: f.numero_n!, importe: f.importe, ambiente: f.ambiente, emisor: f.emisor }, codigo: f.codigo ?? f.propietario, libre: f.libre })}>{f.nc_pendiente ? 'Emitir nota de crédito' : 'Nota de crédito'}</Button>}
          {/* Los rechazos que se listan son de pagos: los de una factura libre no quedan pendientes. */}
          {f.estado === 'rechazado' && !f.es_nc && <Button size="small" onClick={() => setFacturando({ pagoId: f.movimiento_id!, codigo: f.codigo!, moneda: f.moneda })}>Reintentar</Button>}
          {f.estado === 'aprobado' && <Button size="small" onClick={async () => setError(await descargarPdfComprobante(f.id))}>PDF</Button>}
          <Button size="small" onClick={() => verDetalle(f.id)}>Ver detalle</Button>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap size="large">
          <Segmented value={vista} onChange={setVista} options={[{ value: 'hornera', label: 'Desde Hornera' }, { value: 'arca', label: 'En ARCA' }]} />
          <Input type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} style={{ width: 170 }} />
          {vista === 'hornera' && <>
          <Input.Search allowClear placeholder="Buscar depto, receptor, detalle o número" style={{ width: 300 }} value={texto} onChange={(e) => setTexto(e.target.value)} />
          <Button type="primary" onClick={() => setLibre(true)}>Nueva factura</Button>
          </>}
        </Space>
      </Card>
      {vista === 'arca' && <EnArca mes={mes} />}
      {vista === 'hornera' && <>
      {lista && lista.totales.length > 0 && (
        <Space wrap size="large">
          {lista.totales.map((x) => <Typography.Text key={x.emisor_id}><b>{x.emisor}</b>: {pesos(x.neto)} · {x.cantidad} comprobante{x.cantidad === 1 ? '' : 's'}</Typography.Text>)}
        </Space>
      )}
      {error && <Alert type="error" showIcon closable title={error} onClose={() => setError(undefined)} />}
      <Table<FilaComprobante> rowKey="id" size="small" pagination={false} sticky scroll={{ x: 'max-content' }} loading={!lista && !error}
        dataSource={visibles} columns={excel(columnas, lista?.filas)} locale={{ emptyText: 'No hay comprobantes emitidos en este mes.' }} />
      </>}
      <FormFactura a={facturando} alCerrar={(cambio) => { setFacturando(undefined); recargar(cambio); }} />
      <FormFacturaLibre abierto={libre} alCerrar={(emitida) => { setLibre(false); recargar(emitida); }} />
      <FormNotaCredito nc={nc} alCerrar={(cambio) => { setNc(undefined); recargar(cambio); }} />
      <Drawer open={!!detalle} onClose={() => setDetalle(undefined)} size={900} destroyOnHidden
        title={detalle && `${detalle.tipo} ${detalle.numero ?? '(rechazada)'} · ${detalle.codigo ?? detalle.receptor.razon_social}`}>
        {detalle && (
          <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions size="small" column={2} bordered items={[
              { label: 'Estado', children: <Tag color={detalle.estado === 'aprobado' ? 'green' : 'red'}>{detalle.estado}</Tag> },
              { label: 'Ambiente', children: detalle.ambiente },
              { label: 'Fecha', children: detalle.fecha },
              { label: 'Servicio', children: detalle.serv_desde ? `${detalle.serv_desde} a ${detalle.serv_hasta}` : 'Productos' },
              { label: 'Emisor', children: detalle.emisor },
              { label: 'Importe', children: pesos(detalle.importe) },
              { label: 'Receptor', children: `${detalle.receptor.razon_social} · ${detalle.receptor.doc_nro}` },
              { label: 'Condición IVA', children: detalle.receptor.condicion_iva },
              { label: 'CAE', children: detalle.cae ?? '—' },
              { label: 'Vence CAE', children: detalle.cae_vencimiento ?? '—' },
              { label: 'Motivo', children: detalle.motivo ?? '—', span: 2 },
              { label: 'Observaciones', children: detalle.observaciones ?? '—', span: 2 },
              { label: 'Registrado', children: fechaHora(detalle.creado_en), span: 2 },
            ]} />
            <Typography.Text strong>Pedido a ARCA</Typography.Text>
            <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{json(detalle.request_json)}</pre>
            <Typography.Text strong>Respuesta de ARCA</Typography.Text>
            <pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{json(detalle.response_json)}</pre>
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
