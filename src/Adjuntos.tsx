// Comprobantes de un movimiento (planes 068 y 091): varios, foto o PDF. `delMes` son los ya subidos del mismo
// propietario en el mes, para tildarlos: una transferencia que cubre varios deptos se sube una sola vez.
import { useId, useState } from 'react';
import { Button, Checkbox, Space, Typography } from 'antd';
import { PaperClipOutlined } from '@ant-design/icons';
import type { Adjunto } from '../server/adjuntos.ts';
import { subirComprobante, verComprobante } from './api.ts';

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
