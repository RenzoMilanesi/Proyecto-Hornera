// Bot de gastos por Telegram (plan 086): estado del bot, quién puede cargar y lo que llegó en el mes.
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import { PaperClipOutlined } from '@ant-design/icons';
import { excel, type Columna } from './columnas.ts';
import { enviar, fecha, fechaHora, get, hoy, useUnaVez, verComprobante } from './api.ts';

interface EstadoBot { configurado: boolean; bot: string | null; estado: 'andando' | 'detenido' | 'error'; error: string | null; ultimo_mensaje: string | null; ia: boolean }
interface Contacto { id: number; nombre: string; estado: 'pendiente' | 'autorizado' | 'bloqueado'; creado_en: string; ultimo_mensaje: string | null }
interface Mensaje {
  id: number; creado_en: string; contacto: string; texto: string | null; estado: string; respuesta: string | null; error: string | null;
  adjunto_id: number | null; movimientos: { id: number; estado: string }[];
}

const ESTADO_BOT = { andando: ['green', 'andando'], detenido: ['default', 'detenido'], error: ['red', 'con error'] } as const;
const ESTADO_CONTACTO = { pendiente: 'gold', autorizado: 'green', bloqueado: 'red' } as const;
const ESTADO_MENSAJE: Record<string, [string, string]> = {
  cargado: ['green', 'cargado'], pregunta: ['blue', 'preguntó'], rechazado: ['orange', 'no se cargó'], error: ['red', 'error'], ignorado: ['default', 'sin gasto'],
};
const mesActual = () => hoy().slice(0, 7); // local: en UTC, el 31 a la noche ya sería el mes siguiente
const ultimosMeses = () => Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return d.toISOString().slice(0, 7); });
const mensajeDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function FormBot({ abierto, alCerrar }: { abierto: boolean; alCerrar: (guardado: boolean) => void }) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  useEffect(() => { if (abierto) { setError(undefined); form.resetFields(); } }, [abierto, form]);
  const [guardar, guardando] = useUnaVez(async () => {
    const v = await form.validateFields();
    try {
      await enviar('telegram/token', 'PUT', { token: v.token });
      alCerrar(true);
    } catch (e) { setError(mensajeDe(e)); }
  });
  return (
    <Modal open={abierto} title="Configurar el bot de Telegram" okText="Guardar" cancelText="Cancelar" onOk={guardar} confirmLoading={guardando}
      onCancel={() => alCerrar(false)} width={560} destroyOnHidden>
      <Form form={form} layout="vertical">
        <Typography.Text strong>Crear el bot</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          En Telegram, buscá <b>@BotFather</b> y mandale <b>/newbot</b>. Te pide un nombre (por ejemplo "Gastos Hornera") y un usuario
          que termine en "bot". Al final te da el token: copialo acá. Para probar en otra PC, creá otro bot: Telegram deja leer un bot desde una sola.
        </Typography.Paragraph>
        <Form.Item label="Token" name="token" rules={[{ required: true, message: 'Falta el token' }]}
          extra="Queda cifrado en esta PC y no viaja en las copias de seguridad.">
          <Input.Password placeholder="123456789:AA…" autoComplete="new-password" />
        </Form.Item>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export function Telegram() {
  const [estado, setEstado] = useState<EstadoBot>();
  const [contactos, setContactos] = useState<Contacto[]>();
  const [mes, setMes] = useState(mesActual);
  const [mensajes, setMensajes] = useState<Mensaje[]>();
  const [configurar, setConfigurar] = useState(false);
  const [error, setError] = useState<string>();
  const [reintentando, setReintentando] = useState<number | null>(null);

  const cargar = useCallback(() => {
    get<EstadoBot>('telegram').then(setEstado, (e) => setError(mensajeDe(e)));
    get<Contacto[]>('telegram/contactos').then(setContactos, (e) => setError(mensajeDe(e)));
    get<Mensaje[]>(`telegram/mensajes?mes=${mes}`).then(setMensajes, (e) => setError(mensajeDe(e)));
  }, [mes]);
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, 15_000); // ponytail: refresco cada 15 s; sin avisos en vivo
    return () => clearInterval(t);
  }, [cargar]);

  const hacer = async (fn: () => Promise<unknown>) => {
    try { await fn(); setError(undefined); } catch (e) { setError(mensajeDe(e)); }
    cargar();
  };

  const colContactos: Columna<Contacto>[] = [
    { title: 'Nombre', dataIndex: 'nombre' },
    { title: 'Estado', dataIndex: 'estado', filtrar: true, render: (v: Contacto['estado']) => <Tag color={ESTADO_CONTACTO[v]}>{v}</Tag> },
    { title: 'Desde', dataIndex: 'creado_en', render: (v: string) => fecha(v) },
    { title: 'Último mensaje', dataIndex: 'ultimo_mensaje', render: (v: string | null) => (v ? fechaHora(v) : '—') },
    {
      title: '', key: 'acciones', align: 'right',
      render: (_: unknown, c) => (
        <Space size="small">
          {c.estado !== 'autorizado' && <Button size="small" type="primary" onClick={() => hacer(() => enviar(`telegram/contactos/${c.id}`, 'PUT', { estado: 'autorizado' }))}>Autorizar</Button>}
          {c.estado !== 'bloqueado' && (
            <Popconfirm title="No va a poder cargar gastos y el bot no le contesta." okText="Bloquear" cancelText="No"
              onConfirm={() => hacer(() => enviar(`telegram/contactos/${c.id}`, 'PUT', { estado: 'bloqueado' }))}>
              <Button size="small" danger>Bloquear</Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];
  const colMensajes: Columna<Mensaje>[] = [
    { title: 'Llegó', dataIndex: 'creado_en', render: (v: string) => fechaHora(v), onCell: () => ({ style: { whiteSpace: 'nowrap' } }) },
    { title: 'Quién', dataIndex: 'contacto', filtrar: true },
    {
      title: 'Mensaje', dataIndex: 'texto', ellipsis: true,
      render: (v: string | null, m) => <>{m.adjunto_id ? <Typography.Link onClick={() => verComprobante(m.adjunto_id!)} title="Ver el comprobante"><PaperClipOutlined /> </Typography.Link> : null}{v ?? '(sin texto)'}</>,
    },
    { title: 'Estado', dataIndex: 'estado', filtrar: true, etiqueta: (v) => ESTADO_MENSAJE[v as string]?.[1] ?? String(v), render: (v: string) => <Tag color={ESTADO_MENSAJE[v]?.[0]}>{ESTADO_MENSAJE[v]?.[1] ?? v}</Tag> },
    {
      title: 'Respuesta del bot', dataIndex: 'respuesta', ellipsis: true,
      render: (v: string | null, m) => <>{v}{m.error && m.estado === 'error' && <Typography.Text type="danger"> · {m.error}</Typography.Text>}</>,
    },
    {
      title: '', key: 'acciones', align: 'right',
      render: (_: unknown, m) => m.estado === 'error' && (
        <Button size="small" loading={reintentando === m.id} disabled={reintentando !== null}
          onClick={async () => { setReintentando(m.id); await hacer(() => enviar(`telegram/mensajes/${m.id}/reintentar`, 'POST', {})); setReintentando(null); }}>Reintentar</Button>
      ),
    },
  ];

  const [color, etiqueta] = ESTADO_BOT[estado?.estado ?? 'detenido'];
  const pendientes = contactos?.filter((c) => c.estado === 'pendiente').length ?? 0;

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small" title="Bot">
        {estado && !estado.configurado ? (
          <Space wrap>
            <Typography.Text>Todavía no hay un bot configurado.</Typography.Text>
            <Button type="primary" onClick={() => setConfigurar(true)}>Configurar bot</Button>
          </Space>
        ) : (
          <Space wrap size="large">
            <Space><Tag color={color}>{etiqueta}</Tag><Typography.Text strong>{estado?.bot ?? '…'}</Typography.Text></Space>
            <Typography.Text type="secondary">Último mensaje: {estado?.ultimo_mensaje ? fechaHora(estado.ultimo_mensaje) : '—'}</Typography.Text>
            <Button size="small" onClick={() => setConfigurar(true)}>Cambiar bot</Button>
            <Popconfirm title="El bot deja de leer mensajes en esta PC." okText="Quitar" cancelText="No" onConfirm={() => hacer(() => enviar('telegram/token', 'DELETE', {}))}>
              <Button size="small" danger>Quitar bot</Button>
            </Popconfirm>
          </Space>
        )}
        {estado?.error && <Alert style={{ marginTop: 8 }} type="error" showIcon title={estado.error} />}
        {estado && !estado.ia && <Alert style={{ marginTop: 8 }} type="warning" showIcon title="Falta la API key de Anthropic: sin ella el bot no puede leer los gastos. Se carga en Herramientas → Asistente." />}
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          Lee los mensajes mientras Hornera está abierta en esta PC. Si la PC queda apagada más de 24 horas, lo que se mandó en ese tiempo se pierde:
          si el bot no contestó "Anotado", el gasto no entró.
        </Typography.Paragraph>
      </Card>

      {error && <Alert type="error" showIcon closable title={error} onClose={() => setError(undefined)} />}

      <Card size="small" title={`Contactos${pendientes ? ` · ${pendientes} por autorizar` : ''}`}>
        <Typography.Paragraph type="secondary">
          Solo cargan gastos los autorizados. Quien le escribe al bot por primera vez aparece acá como pendiente.
        </Typography.Paragraph>
        <Table<Contacto> rowKey="id" size="small" pagination={false} loading={!contactos} dataSource={contactos} columns={excel(colContactos, contactos)} />
      </Card>

      <Card size="small" title="Mensajes" extra={<Select style={{ width: 120 }} value={mes} onChange={setMes} options={ultimosMeses().map((m) => ({ value: m, label: m }))} />}>
        <Table<Mensaje> rowKey="id" size="small" pagination={false} sticky scroll={{ x: 'max-content' }} loading={!mensajes}
          dataSource={mensajes} columns={excel(colMensajes, mensajes)} />
      </Card>

      <FormBot abierto={configurar} alCerrar={(guardado) => { setConfigurar(false); if (guardado) cargar(); }} />
    </Space>
  );
}
