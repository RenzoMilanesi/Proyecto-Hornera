// Comprobantes de un movimiento (planes 068 y 091): varios, foto o PDF. `delMes` son los ya subidos del mismo
// propietario en el mes, para tildarlos: una transferencia que cubre varios deptos se sube una sola vez.
import { useEffect, useId, useState } from 'react';
import { Alert, Button, Checkbox, Modal, Space, Typography } from 'antd';
import { PaperClipOutlined } from '@ant-design/icons';
import type { Adjunto } from '../server/adjuntos.ts';
import { enviar, fecha, subirComprobante, useUnaVez, verComprobante } from './api.ts';

export type { Adjunto };

export function ElegirAdjuntos({ valor, onChange, delMes = [], alError }: {
  valor: Adjunto[]; onChange: (v: Adjunto[]) => void; delMes?: Adjunto[]; alError: (mensaje: string) => void;
}) {
  const [subiendo, setSubiendo] = useState(false);
  const id = useId();
  const subir = async (archivos: File[]) => {
    if (!archivos.length) return;
    setSubiendo(true);
    const nuevos: Adjunto[] = [];
    try {
      for (const a of archivos) nuevos.push({ id: await subirComprobante(a), nombre: a.name });
    } catch (e) {
      alError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubiendo(false);
      if (nuevos.length) onChange([...valor, ...nuevos]); // los que subieron antes del error quedan
    }
  };
  const lista = [...valor, ...delMes.filter((a) => !valor.some((v) => v.id === a.id))];
  return (
    <Space orientation="vertical" size={4}>
      {lista.map((a) => (
        <Space key={a.id} size={6}>
          <Checkbox checked={valor.some((v) => v.id === a.id)}
            onChange={(e) => onChange(e.target.checked ? [...valor, a] : valor.filter((v) => v.id !== a.id))} />
          <Typography.Link onClick={() => verComprobante(a.id)} title="Ver el comprobante"><PaperClipOutlined /> {a.nombre}</Typography.Link>
        </Space>
      ))}
      <Button loading={subiendo} onClick={() => document.getElementById(id)?.click()}>Adjuntar fotos o PDF</Button>
      <input id={id} type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: 'none' }} // hidden no alcanza: antd muestra los input file de un Form.Item
        onChange={(e) => { void subir([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </Space>
  );
}

// Un clip por comprobante, para las tablas.
export const Clips = ({ adjuntos }: { adjuntos: Adjunto[] }) => (
  <>{adjuntos.map((a) => <Typography.Link key={a.id} onClick={() => verComprobante(a.id)} title={`Ver ${a.nombre}`}><PaperClipOutlined /> </Typography.Link>)}</>
);

// Los comprobantes de un movimiento ya hecho (planes 091 y 092). También en meses cerrados y anulados: no cambian plata.
// Con `delMes` es un pago o adelanto de Transferencias; sin él, cualquier movimiento desde Movimientos.
export interface AAdjuntar { id: number; tipo: string; codigo: string; quien: string; rotulo?: string; fecha: string; importe: string; adjuntos: Adjunto[] }
export function FormAdjuntos({ m, delMes, alCerrar }: { m?: AAdjuntar; delMes?: Adjunto[]; alCerrar: (guardado: boolean) => void }) {
  const [adjuntos, setAdjuntos] = useState<Adjunto[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => { if (m) { setError(undefined); setAdjuntos(m.adjuntos); } }, [m]);
  const [guardar, guardando] = useUnaVez(async () => {
    try {
      await enviar(`movimientos/${m!.id}/adjuntos`, 'PUT', { adjuntos: adjuntos.map((a) => a.id) });
      alCerrar(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  });
  return (
    <Modal open={!!m} title={m && `Comprobantes de ${m.codigo} · ${m.tipo}`} okText="Guardar" cancelText="Cancelar" onOk={guardar}
      confirmLoading={guardando} onCancel={() => alCerrar(false)} width={560} destroyOnHidden>
      {m && (
        <dl className="ficha">
          <dt>{m.rotulo ?? 'Propietario'}</dt><dd><b>{m.quien}</b></dd>
          <dt>{m.tipo}</dt><dd>{fecha(m.fecha)} · <b>{m.importe}</b></dd>
        </dl>
      )}
      <Typography.Text strong>{delMes ? 'Comprobantes de la transferencia' : 'Comprobantes'}</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
        {delMes ? 'Fotos o PDF. Si una transferencia cubre varios deptos, tildá la que ya se subió. Van en el mail del mes al propietario.'
          : 'Fotos o PDF del ticket, la factura o la transferencia.'}
      </Typography.Paragraph>
      <ElegirAdjuntos valor={adjuntos} onChange={setAdjuntos} delMes={delMes} alError={setError} />
      {error && <Alert type="error" showIcon title={error} style={{ marginTop: 12 }} />}
    </Modal>
  );
}
