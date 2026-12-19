// Factura libre (plan 095): desde Comprobantes, a un tercero o a un propietario, por lo que diga la descripción.
// El tercero se da de alta y se edita acá mismo: no hay pantalla de Terceros.
import { useEffect, useState } from 'react';
import { Alert, Button, Col, Form, Input, InputNumber, Modal, Radio, Row, Segmented, Select, Space, Typography } from 'antd';
import { BarraTope } from './Emisores.tsx';
import { CONDICIONES } from './Propietarios.tsx';
import { conTope, type EmisorLista } from './Transferencias.tsx';
import { entradaPlata, enviar, get, hoy, nivelTope, useUnaVez } from './api.ts';
import { restarDias, validarCuit } from '../server/fiscal.ts';
import type { ReceptoresLibre } from '../server/facturacion.ts';
import type { Tercero } from '../server/terceros.ts';

const textoError = (e: unknown) => (e instanceof Error ? e.message : String(e));
const DIAS_ATRAS = { 1: 5, 2: 10 } as const;   // los que acepta ARCA según el concepto (igual que el servidor)
const delMes = (iso: string) => {
  const [a, m] = iso.split('-').map(Number);
  return { serv_desde: `${iso.slice(0, 7)}-01`, serv_hasta: new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10) };
};

// Alta o edición de un tercero. Avisa con el tercero guardado para dejarlo elegido.
function FormTercero({ t, alCerrar }: { t?: Tercero | 'nuevo'; alCerrar: (guardado?: Tercero) => void }) {
  const [form] = Form.useForm();
  const [error, setError] = useState<string>();
  const docTipo = Form.useWatch('doc_tipo', form);
  useEffect(() => {
    if (!t) return;
    setError(undefined);
    form.setFieldsValue(t === 'nuevo' ? { razon_social: '', doc_tipo: 80, doc_nro: '', condicion_iva: undefined, domicilio: '' } : t);
  }, [t, form]);
  const guardar = async () => {
    const v = await form.validateFields().catch(() => null);
    if (!v) return;
    try {
      alCerrar(await enviar<Tercero>(t === 'nuevo' ? 'terceros' : `terceros/${(t as Tercero).id}`, t === 'nuevo' ? 'POST' : 'PUT', v));
    } catch (e) {
      setError(textoError(e));
    }
  };
  const [guardarUnaVez, guardando] = useUnaVez(guardar);
  return (
    <Modal open={!!t} title={t === 'nuevo' ? 'Nuevo tercero' : t && `Datos fiscales de ${t.razon_social}`} okText="Guardar" cancelText="Cancelar"
      onOk={guardarUnaVez} confirmLoading={guardando} onCancel={() => alCerrar()} width={560} destroyOnHidden>
      <Form form={form} layout="vertical">
        <Typography.Text strong>Receptor de la factura</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          Una empresa o persona a la que se le factura y que no es propietario. Las facturas ya emitidas no cambian si se editan estos datos.
        </Typography.Paragraph>
        <Form.Item label="Razón social" name="razon_social" rules={[{ required: true, whitespace: true, message: 'Falta la razón social' }]}><Input /></Form.Item>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Tipo de documento" name="doc_tipo">
              <Radio.Group optionType="button" options={[{ value: 80, label: 'CUIT' }, { value: 96, label: 'DNI' }]} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="Número" name="doc_nro" dependencies={['doc_tipo']} rules={[{
              validator: async (_, v: string) => {
                const n = String(v ?? '').replace(/\D/g, '');
                if (!n) throw new Error(docTipo === 96 ? 'Falta el DNI' : 'Falta el CUIT');
                if (docTipo === 80 && !validarCuit(n)) throw new Error('CUIT inválido: el dígito verificador no cierra');
                if (docTipo === 96 && !/^\d{7,8}$/.test(n)) throw new Error('El DNI son 7 u 8 dígitos');
              },
            }]}>
              <Input placeholder={docTipo === 96 ? '12345678' : '20-12345678-9'} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Condición frente al IVA" name="condicion_iva" rules={[{ required: true, message: 'Elegí la condición' }]}>
              <Select options={CONDICIONES} />
            </Form.Item>
          </Col>
          <Col span={12}><Form.Item label="Domicilio" name="domicilio" extra="Opcional: sale en el PDF de la factura."><Input /></Form.Item></Col>
        </Row>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}

export function FormFacturaLibre({ abierto, alCerrar }: { abierto: boolean; alCerrar: (emitida: boolean) => void }) {
  const [form] = Form.useForm();
  const [emisores, setEmisores] = useState<EmisorLista[]>([]);
  const [receptores, setReceptores] = useState<ReceptoresLibre>({ terceros: [], propietarios: [] });
  const [tercero, setTercero] = useState<Tercero | 'nuevo'>();
  const [error, setError] = useState<string>();
  const [revisar, setRevisar] = useState(false);   // ARCA pudo haber autorizado el intento anterior
  const [emitiendo, setEmitiendo] = useState(false);
  const receptor = Form.useWatch('receptor', form) as string | undefined;
  const concepto = (Form.useWatch('concepto', form) ?? 2) as 1 | 2;
  const emisorId = Form.useWatch('emisor_id', form) as number | undefined;
  const importe = Form.useWatch('importe', form) as number | undefined;

  const cargarReceptores = () => get<ReceptoresLibre>('facturas/receptores').then(setReceptores, (e) => setError(textoError(e)));
  useEffect(() => {
    if (!abierto) return;
    setError(undefined); setRevisar(false);
    form.resetFields();
    form.setFieldsValue({ concepto: 2, fecha: hoy(), ...delMes(hoy()) });
    get<EmisorLista[]>('emisores').then((es) => {
      const activos = es.filter((e) => e.activo && e.certificado && e.tiene_clave);
      setEmisores(activos);
      if (activos.length === 1) form.setFieldValue('emisor_id', activos[0].id);
    }, (e) => setError(textoError(e)));
    cargarReceptores();
  }, [abierto, form]);

  // Tope del monotributo (plan 093): cómo queda el emisor con esta factura. Avisa, no impide.
  const emisor = emisores.find((e) => e.id === emisorId);
  const tope = conTope(emisor) ? emisor.tope : null;
  const conFactura = (emisor?.facturado_anio ?? 0) + Math.round((importe ?? 0) * 100);
  const nivel = tope ? nivelTope(conFactura, tope) : null;
  const terceroElegido = receptor?.startsWith('t:') ? receptores.terceros.find((t) => `t:${t.id}` === receptor) : undefined;

  const emitir = async () => {
    const v = await form.validateFields().catch(() => null);  // los errores ya se ven en los campos
    if (!v) return;
    const [tipo, id] = String(v.receptor).split(':');
    setEmitiendo(true);
    try {
      await enviar('facturas/libre', 'POST', {
        emisor_id: v.emisor_id, receptor: tipo === 't' ? { tercero_id: Number(id) } : { propietario_id: Number(id) },
        descripcion: v.descripcion, importe: Math.round(v.importe * 100), concepto: v.concepto, fecha: v.fecha,
        ...(v.concepto === 2 ? { serv_desde: v.serv_desde, serv_hasta: v.serv_hasta } : {}), revisado: revisar,
      });
      alCerrar(true);
    } catch (e) {
      setRevisar(!!(e as { cuerpo?: { revisar?: number } }).cuerpo?.revisar);
      setError(textoError(e));
    } finally {
      setEmitiendo(false);
    }
  };

  return (
    <Modal open={abierto} title="Nueva factura" okText={revisar ? 'Ya lo revisé: emitir igual' : 'Emitir'} cancelText="Cancelar"
      onOk={emitir} onCancel={() => alCerrar(false)} width={560} confirmLoading={emitiendo} destroyOnHidden mask={{ closable: false }}>
      <Form form={form} layout="vertical" onValuesChange={(c) => {
        // El 'Ya lo revisé' es del aviso de ese emisor: con otro, se vuelve a preguntar (plan 096).
        if ('emisor_id' in c) { setRevisar(false); setError(undefined); }
        // El período sigue al mes de la fecha mientras no se lo toque a mano.
        if (c.fecha && !form.isFieldTouched('serv_desde') && !form.isFieldTouched('serv_hasta')) form.setFieldsValue(delMes(c.fecha));
      }}>
        <Typography.Text strong>Receptor</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          Un tercero (empresa o persona que no es propietario) o un propietario, por algo que no son los honorarios de un pago.
        </Typography.Paragraph>
        <Form.Item name="receptor" rules={[{ required: true, message: 'Elegí a quién se le factura' }]}
          extra={<Space size="small" style={{ marginTop: 4 }}>
            <Button size="small" onClick={() => setTercero('nuevo')}>+ Nuevo tercero</Button>
            {terceroElegido && <Button size="small" onClick={() => setTercero(terceroElegido)}>Editar tercero</Button>}
          </Space>}>
          <Select showSearch optionFilterProp="label" placeholder="Buscar por nombre o CUIT" options={[
            { label: 'Terceros', options: receptores.terceros.map((t) => ({ value: `t:${t.id}`, label: `${t.razon_social} · ${t.doc_nro}` })) },
            {
              label: 'Propietarios', options: receptores.propietarios.map((p) => ({
                value: `p:${p.id}`, disabled: !p.completo,
                label: p.completo ? `${p.razon_social} · ${p.doc_nro}` : `${p.nombre} · faltan datos fiscales (Propietarios → Datos fiscales)`,
              })),
            },
          ]} />
        </Form.Item>

        <Typography.Text strong>Comprobante</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          La fecha puede ser hasta {DIAS_ATRAS[concepto]} días antes de hoy, nunca posterior. Con Servicios va el período que se factura.
        </Typography.Paragraph>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item label="Emisor" name="emisor_id" rules={[{ required: true, message: 'Elegí quién factura' }]}
              validateStatus={nivel === 'cerca' || nivel === 'pasa' ? 'warning' : undefined}
              help={nivel === 'pasa' ? `Con esta factura ${emisor!.nombre} pasa el tope del monotributo.`
                : nivel === 'cerca' ? `Con esta factura ${emisor!.nombre} llega al ${Math.round((100 * conFactura) / tope!)} % del tope.` : undefined}
              extra={!emisores.length && 'Ningún emisor tiene el certificado cargado (Hornera → Emisores).'}>
              <Select placeholder="Quién factura" style={{ width: '100%' }}
                options={emisores.map((e) => ({ value: e.id, label: e.ambiente === 'produccion' ? e.nombre : `${e.nombre} (homologación)` }))} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="Concepto" name="concepto">
              <Segmented block options={[{ value: 1, label: 'Productos' }, { value: 2, label: 'Servicios' }]} />
            </Form.Item>
          </Col>
        </Row>
        {tope && <Form.Item label={`Tope ${hoy().slice(0, 4)} con esta factura`}><BarraTope facturado={conFactura} tope={tope} /></Form.Item>}
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item label="Fecha" name="fecha" rules={[{ required: true, message: 'Falta la fecha' }]}>
              <Input type="date" min={restarDias(hoy(), DIAS_ATRAS[concepto])} max={hoy()} />
            </Form.Item>
          </Col>
          {concepto === 2 && <>
            <Col span={8}><Form.Item label="Servicio desde" name="serv_desde" rules={[{ required: true, message: 'Falta' }]}><Input type="date" /></Form.Item></Col>
            <Col span={8}><Form.Item label="Hasta" name="serv_hasta" rules={[{ required: true, message: 'Falta' }]}><Input type="date" /></Form.Item></Col>
          </>}
        </Row>

        <Typography.Text strong>Detalle</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>Lo que se factura sale en el PDF; a ARCA solo va el importe.</Typography.Paragraph>
        <Row gutter={12}>
          <Col span={16}>
            <Form.Item label="Descripción" name="descripcion" rules={[{ required: true, whitespace: true, message: 'Falta la descripción' }]}>
              <Input maxLength={200} placeholder="Limpieza extra del departamento" />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="Importe" name="importe" rules={[{ required: true, message: 'Falta el importe' }, { type: 'number', min: 0.01, message: 'Mayor que 0' }]}>
              <InputNumber {...entradaPlata} prefix="$" style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
      </Form>
      {error && <Alert type="error" showIcon title={error} />}
      <FormTercero t={tercero} alCerrar={async (t) => {
        setTercero(undefined);
        if (!t) return;
        await cargarReceptores();
        form.setFieldValue('receptor', `t:${t.id}`);
      }} />
    </Modal>
  );
}
