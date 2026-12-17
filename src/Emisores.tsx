// Quién factura los honorarios en ARCA (Lautaro, Amancay) y su certificado (plan 031).
import { useEffect, useState } from 'react';
import { Alert, Button, Col, Form, Input, InputNumber, Modal, Popconfirm, Progress, Radio, Row, Select, Space, Switch, Table, Tag, theme, Typography, Upload } from 'antd';
import { entradaPlata, enviar, fecha, get, hoy, nivelTope, pesos, useUnaVez } from './api.ts';

interface Emisor {
  id: number; nombre: string; razon_social: string; cuit: string; condicion_iva: string; punto_venta: number;
  domicilio: string | null; ingresos_brutos: string | null; inicio_actividades: string | null;
  ambiente: 'homologacion' | 'produccion'; activo: number;
  certificado: { alias: string; vence: string } | null; tiene_clave: boolean;
  tope: number | null; facturado_anio: number;   // centavos; lo facturado desde el 01/01 (plan 093)
  facturado_inicial: number | null; facturado_al: string | null;   // lo del panel de ARCA a esa fecha, cargado a mano
}

const CONDICIONES = [
  { value: 'monotributista', label: 'Monotributista (Factura C)' },
  { value: 'responsable_inscripto', label: 'Responsable inscripto (Factura A/B)' },
  { value: 'exento', label: 'Exento (Factura C)' },
];
const NOMBRE_CBTE: Record<number, string> = { 1: 'Factura A', 6: 'Factura B', 11: 'Factura C' };
const cuitConGuiones = (c: string) => `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`;
const diasHasta = (iso: string) => Math.floor((new Date(`${iso}T00:00:00`).getTime() - Date.now()) / 86_400_000);
const ambiente = (a: Emisor['ambiente']) => (a === 'produccion' ? <Tag color="green">producción</Tag> : <Tag color="orange">homologación</Tag>);

// Lo facturado contra el tope del monotributo (plan 093): amarilla desde el 80 %, roja al pasarlo. Sin tope, solo el importe.
export function BarraTope({ facturado, tope }: { facturado: number; tope: number | null }) {
  const { token } = theme.useToken();
  const nivel = nivelTope(facturado, tope);
  if (!nivel || !tope) return <Typography.Text type="secondary">{pesos(facturado)} · sin tope cargado</Typography.Text>;
  const pct = Math.round((facturado / tope) * 100);
  return (
    <div style={{ minWidth: 220 }}>
      {/* status explícito: con 100 % antd la pintaría de verde ("success") */}
      <Progress percent={Math.max(0, Math.min(pct, 100))} format={() => `${pct} %`} size="small" style={{ margin: 0 }}
        status={nivel === 'pasa' ? 'exception' : 'normal'} strokeColor={nivel === 'cerca' ? token.colorWarning : undefined} />
      <Typography.Text type={nivel === 'pasa' ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>
        {pesos(facturado)} de {pesos(tope)}{nivel === 'pasa' && ` · se pasó por ${pesos(facturado - tope)}`}
      </Typography.Text>
    </div>
  );
}

// Estado del certificado: vencido, por vencer (30 días), sin clave en esta PC o al día.
function EstadoCertificado({ e }: { e: Emisor }) {
  if (!e.certificado) return <Tag color="red">sin certificado</Tag>;
  const dias = diasHasta(e.certificado.vence);
  return (
    <Space size={4} wrap>
      <span>vence {fecha(e.certificado.vence)}</span>
      {dias < 0 ? <Tag color="red">vencido</Tag> : dias <= 30 ? <Tag color="orange">vence en {dias} días</Tag> : null}
      {!e.tiene_clave && <Tag color="red">falta la clave en esta PC</Tag>}
    </Space>
  );
}

function FormEmisor({ e, abierto, alCerrar }: { e?: Emisor; abierto: boolean; alCerrar: (guardado: boolean) => void }) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  const ambienteElegido = Form.useWatch('ambiente', form);
  useEffect(() => {
    if (!abierto) return;
    setError(undefined);
    form.setFieldsValue(e ? { ...e, activo: !!e.activo, tope: e.tope == null ? null : e.tope / 100, facturado_inicial: e.facturado_inicial == null ? null : e.facturado_inicial / 100 } : { condicion_iva: 'monotributista', ambiente: 'homologacion', activo: true });
  }, [abierto, e, form]);
  const guardar = async () => {
    const v = await form.validateFields();
    try {
      const cuerpo = { ...v, cuit: String(v.cuit ?? e?.cuit ?? ''), activo: !e || v.activo ? 1 : 0, tope: v.tope ? Math.round(v.tope * 100) : null,
        facturado_inicial: v.facturado_inicial == null ? null : Math.round(v.facturado_inicial * 100), facturado_al: v.facturado_al || null };  // el alta no muestra "Activo": nace activo
      await (e ? enviar(`emisores/${e.id}`, 'PUT', cuerpo) : enviar('emisores', 'POST', cuerpo));
      alCerrar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const [guardarUnaVez, guardando] = useUnaVez(guardar);
  return (
    <Modal open={abierto} title={e ? `Datos de ${e.nombre}` : 'Nuevo emisor'} okText="Guardar" cancelText="Cancelar" onOk={guardarUnaVez} confirmLoading={guardando} width={560}
      onCancel={() => alCerrar(false)} destroyOnHidden>
      {e && (
        <dl className="ficha">
          <dt>Emisor</dt><dd><b>{e.nombre}</b> · {e.razon_social}</dd>
          <dt>CUIT</dt><dd>{cuitConGuiones(e.cuit)}</dd>
          <dt>Certificado</dt><dd><EstadoCertificado e={e} /></dd>
          {!e.activo && <><dt>Estado</dt><dd><Tag color="red">de baja</Tag> no se ofrece para facturar</dd></>}
        </dl>
      )}
      <Form form={form} layout="vertical">
        <Typography.Text strong>Datos fiscales</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>Tal como figuran en la constancia de inscripción de ARCA; salen impresos en la factura.</Typography.Paragraph>
        <Row gutter={12}>
          <Col span={12}><Form.Item label="Nombre" name="nombre" rules={[{ required: true, message: 'Falta el nombre' }]}><Input placeholder="Lautaro" /></Form.Item></Col>
          <Col span={12}>
            <Form.Item label="CUIT" name="cuit" rules={e ? [] : [{ required: true, pattern: /^\d{2}-?\d{8}-?\d$/, message: '11 dígitos' }]}
              extra={e ? 'No se cambia: el certificado y las facturas son de este CUIT.' : undefined}>
              <Input disabled={!!e} placeholder={e ? cuitConGuiones(e.cuit) : '20-12345678-9'} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item label="Razón social" name="razon_social" rules={[{ required: true, message: 'Falta la razón social' }]}><Input /></Form.Item>
        <Row gutter={12}>
          <Col span={12}><Form.Item label="Condición frente al IVA" name="condicion_iva" rules={[{ required: true }]}><Select options={CONDICIONES} /></Form.Item></Col>
          <Col span={12}><Form.Item label="Inicio de actividades" name="inicio_actividades"><Input type="date" style={{ width: '100%' }} /></Form.Item></Col>
        </Row>
        <Row gutter={12}>
          <Col span={12}><Form.Item label="Domicilio" name="domicilio"><Input /></Form.Item></Col>
          <Col span={12}><Form.Item label="Ingresos brutos" name="ingresos_brutos"><Input /></Form.Item></Col>
        </Row>
        <Typography.Text strong>Facturación electrónica</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>El punto de venta tiene que ser de tipo "Web Services" (no el de Comprobantes en Línea).</Typography.Paragraph>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Punto de venta" name="punto_venta" rules={[{ required: true, type: 'number', min: 1, max: 99999, message: 'Entre 1 y 99999' }]}>
              <InputNumber precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="Ambiente" name="ambiente" extra={e?.certificado && ambienteElegido !== e.ambiente
              ? <Typography.Text type="warning">Al guardar se borra el certificado: el de un ambiente no sirve en el otro.</Typography.Text>
              : 'Homologación es de prueba: las facturas no valen.'}>
              <Radio.Group optionType="button" options={[{ value: 'homologacion', label: 'Homologación' }, { value: 'produccion', label: 'Producción' }]} />
            </Form.Item>
          </Col>
        </Row>
        <Typography.Text strong>Tope del monotributo</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          El de su categoría, como figura en el portal de Monotributo. Se cambia a mano cuando ARCA actualiza los valores.
          Lo facturado se cuenta desde el 01/01, igual que el portal; solo avisa, nunca impide facturar.
        </Typography.Paragraph>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Tope anual" name="tope" rules={[{ type: 'number', min: 0.01, message: 'Mayor que 0' }]} extra="Vacío: sin tope ni barra.">
              <InputNumber {...entradaPlata} prefix="$" style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Facturado según ARCA" name="facturado_inicial" rules={[{ type: 'number', min: 0, message: '0 o más' }]}
              extra="El monto facturado del panel, si la app no tiene todo lo de este año.">
              <InputNumber {...entradaPlata} prefix="$" style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="Al día" name="facturado_al" extra="La última fecha del panel. La barra le suma lo emitido después; en año nuevo deja de contar.">
              <Input type="date" max={hoy()} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        {e && <Form.Item label="Activo" name="activo" valuePropName="checked" extra="Un emisor inactivo no se ofrece para facturar."><Switch /></Form.Item>}
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

function FormCertificado({ e, alCerrar }: { e?: Emisor; alCerrar: (guardado: boolean) => void }) {
  const [archivos, setArchivos] = useState<{ crt?: string; key?: string }>({});
  const [error, setError] = useState<string>();
  useEffect(() => { if (e) { setArchivos({}); setError(undefined); } }, [e]);
  // Se lee el archivo en el navegador y se manda como texto; Upload no sube nada solo.
  const elegir = (campo: 'crt' | 'key', accept: string) => (
    <Upload accept={accept} maxCount={1} beforeUpload={(f) => { f.text().then((t) => setArchivos((a) => ({ ...a, [campo]: t }))); return false; }}
      onRemove={() => setArchivos((a) => ({ ...a, [campo]: undefined }))}>
      <Button>Elegir archivo</Button>
    </Upload>
  );
  const guardar = async () => {
    try {
      await enviar(`emisores/${e!.id}/certificado`, 'POST', archivos);
      alCerrar(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const [guardarUnaVez, guardando] = useUnaVez(guardar);
  return (
    <Modal open={!!e} title={e && `Certificado de ARCA de ${e.nombre}`} okText="Guardar" cancelText="Cancelar" onOk={guardarUnaVez} confirmLoading={guardando} width={560}
      okButtonProps={{ disabled: !archivos.crt || !archivos.key }} onCancel={() => alCerrar(false)} destroyOnHidden>
      {e && (
        <dl className="ficha">
          <dt>Emisor</dt><dd><b>{e.nombre}</b> · CUIT {cuitConGuiones(e.cuit)}</dd>
          <dt>Ambiente</dt><dd>{ambiente(e.ambiente)}</dd>
          <dt>Actual</dt><dd><EstadoCertificado e={e} /></dd>
        </dl>
      )}
      <Typography.Text strong>Archivos del certificado</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
        El .crt lo descarga ARCA al asociar el certificado; el .key es la clave privada que se generó con openssl.
        La clave queda cifrada en esta PC y no viaja en los backups: se carga solo desde la PC servidor.
      </Typography.Paragraph>
      <Form layout="vertical">
        <Row gutter={12}>
          <Col span={12}><Form.Item label="Certificado (.crt)">{elegir('crt', '.crt,.pem,.cer')}</Form.Item></Col>
          <Col span={12}><Form.Item label="Clave privada (.key)">{elegir('key', '.key,.pem')}</Form.Item></Col>
        </Row>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export function Emisores() {
  const { token } = theme.useToken();
  const [emisores, setEmisores] = useState<Emisor[]>();
  const [editando, setEditando] = useState<{ e?: Emisor }>();
  const [certificado, setCertificado] = useState<Emisor>();
  const [probando, setProbando] = useState<number>();
  const [aviso, setAviso] = useState<{ tipo: 'success' | 'error'; texto: string }>();
  const [version, setVersion] = useState(0);
  useEffect(() => { get<Emisor[]>('emisores').then(setEmisores, (e) => setAviso({ tipo: 'error', texto: String(e) })); }, [version]);
  const cerrar = (guardado: boolean) => { setEditando(undefined); setCertificado(undefined); if (guardado) setVersion((v) => v + 1); };

  const probar = async (e: Emisor) => {
    setProbando(e.id);
    setAviso(undefined);
    try {
      const r = await enviar<{ cbteTipo: number; ultimo: number }>(`emisores/${e.id}/probar`, 'POST', {});
      setAviso({ tipo: 'success', texto: `ARCA respondió bien para ${e.nombre}: último comprobante autorizado ${NOMBRE_CBTE[r.cbteTipo]} `
        + `n.º ${r.ultimo} del punto de venta ${e.punto_venta}${r.ultimo === 0 ? ' (todavía ninguno)' : ''}.` });
    } catch (err) {
      setAviso({ tipo: 'error', texto: `${e.nombre}: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setProbando(undefined);
    }
  };

  const borrar = async (e: Emisor) => {
    setAviso(undefined);
    try {
      await enviar(`emisores/${e.id}`, 'DELETE', {});
      setAviso({ tipo: 'success', texto: `${e.nombre} se borró.` });
      setVersion((v) => v + 1);
    } catch (err) {
      setAviso({ tipo: 'error', texto: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      {aviso && <Alert type={aviso.tipo} showIcon closable title={aviso.texto} onClose={() => setAviso(undefined)} />}
      <div><Button type="primary" onClick={() => setEditando({})}>Nuevo emisor</Button></div>
      <Table<Emisor> rowKey="id" size="small" pagination={false} loading={!emisores} dataSource={emisores} scroll={{ x: 'max-content' }}
        // De baja: fila apagada y tachada, para que no se confunda con uno que factura.
        onRow={(e) => ({ style: e.activo ? undefined : { opacity: 0.5, background: token.colorFillTertiary } })} columns={[
        {
          title: 'Emisor', dataIndex: 'nombre', render: (v: string, e) => (
            <>
              <Typography.Text delete={!e.activo} strong={!!e.activo}>{v}</Typography.Text> {!e.activo && <Tag color="red">de baja</Tag>}
              <br /><Typography.Text type="secondary">{e.razon_social}</Typography.Text>
            </>
          ),
        },
        { title: 'CUIT', dataIndex: 'cuit', render: cuitConGuiones },
        { title: 'Condición', dataIndex: 'condicion_iva', render: (v: string) => CONDICIONES.find((c) => c.value === v)?.label },
        { title: 'Punto de venta', dataIndex: 'punto_venta', align: 'right' },
        { title: 'Ambiente', dataIndex: 'ambiente', render: ambiente },
        { title: 'Certificado', key: 'certificado', render: (_: unknown, e) => <EstadoCertificado e={e} /> },
        {
          title: `Facturado en ${hoy().slice(0, 4)}`, key: 'tope', render: (_: unknown, e) => (e.ambiente === 'produccion'
            ? <BarraTope facturado={e.facturado_anio} tope={e.tope} /> : <Typography.Text type="secondary">— (homologación)</Typography.Text>),
        },
        {
          title: '', key: 'acciones', render: (_: unknown, e) => (
            <Space>
              <Button size="small" onClick={() => setEditando({ e })}>Editar</Button>
              <Button size="small" onClick={() => setCertificado(e)}>Certificado</Button>
              <Button size="small" loading={probando === e.id} disabled={!e.certificado || !e.tiene_clave} onClick={() => probar(e)}>Probar</Button>
              <Popconfirm title={`¿Borrar a ${e.nombre}?`} description="Solo se puede si no emitió comprobantes; si emitió, desactivalo desde Editar."
                okText="Borrar" okButtonProps={{ danger: true }} cancelText="No" onConfirm={() => borrar(e)}>
                <Button size="small" danger>Borrar</Button>
              </Popconfirm>
            </Space>
          ),
        },
      ]} />
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        "Probar" pide a ARCA el último comprobante autorizado: si responde, el certificado, el permiso de facturación electrónica (wsfe) y el punto de venta están bien.
        El certificado vale 2 años: renovalo antes de que venza, o no se va a poder facturar.
      </Typography.Paragraph>
      <FormEmisor e={editando?.e} abierto={!!editando} alCerrar={cerrar} />
      <FormCertificado e={certificado} alCerrar={cerrar} />
    </Space>
  );
}
