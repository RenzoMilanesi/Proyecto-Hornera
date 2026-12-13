import { useEffect, useState } from 'react';
import { Alert, Button, Layout, Menu, Space, theme, Typography } from 'antd';
import type { MenuProps } from 'antd';
import { Importar } from './Importar.tsx';
import { Stays } from './Stays.tsx';
import { Liquidacion } from './Liquidacion.tsx';
import { Movimientos } from './Movimientos.tsx';
import { GastosAjenos } from './GastosAjenos.tsx';
import { Telegram } from './Telegram.tsx';
import { Tarjetas } from './Tarjetas.tsx';
import { Limpieza } from './Limpieza.tsx';
import { Cuentas } from './Cuentas.tsx';
import { Transferencias } from './Transferencias.tsx';
import { Terminales } from './Terminales.tsx';
import { Copias } from './Copias.tsx';
import { Resumen } from './Resumen.tsx';
import { ResumenHornera } from './ResumenHornera.tsx';
import { Deptos } from './Deptos.tsx';
import { Propietarios } from './Propietarios.tsx';
import { Historial } from './Historial.tsx';
import { Comprobantes } from './Comprobantes.tsx';
import { Emparejar } from './Emparejar.tsx';
import { Emisores } from './Emisores.tsx';
import { Auditoria } from './Auditoria.tsx';
import { Vencimientos } from './Vencimientos.tsx';
import { Campanita } from './Avisos.tsx';
import { ConfigAsistente, mesVisto, PanelAsistente } from './Asistente.tsx';
import { colores } from './tema.ts';

const secciones = {
  resumen: { grupo: '', titulo: 'Resumen', ayuda: 'Cómo viene el mes en los deptos: ocupación, tarifas y lo cobrado.', vista: <Resumen /> },
  resumenHornera: { grupo: 'Hornera', titulo: 'Resumen Hornera', ayuda: 'Cuánto ganó Hornera en el mes, qué falta pagar y cuánto queda disponible.', vista: <ResumenHornera /> },
  movimientos: { grupo: 'Hornera', titulo: 'Movimientos', ayuda: 'Gastos, ingresos, adelantos y transferencias entre cuentas. No se borran: se anulan.', vista: <Movimientos /> },
  cuentas: { grupo: 'Hornera', titulo: 'Cuentas', ayuda: 'Cuentas de la empresa con su saldo y a qué cuenta entra cada medio de pago.', vista: <Cuentas /> },
  vencimientos: { grupo: 'Hornera', titulo: 'Vencimientos', ayuda: 'Impuestos y servicios que paga Hornera y vencen en el mes: qué falta pagar.', vista: <Vencimientos /> },
  limpieza: { grupo: 'Hornera', titulo: 'Limpieza', ayuda: 'Horas que cargan las chicas en el Form y lo que se le paga a la coordinadora por período, con lo de cada una. Es un gasto de Hornera.', vista: <Limpieza /> },
  comprobantes: { grupo: 'Hornera', titulo: 'Comprobantes', ayuda: 'Facturas y notas de crédito emitidas en ARCA, por mes de emisión.', vista: <Comprobantes /> },
  emisores: { grupo: 'Hornera', titulo: 'Emisores', ayuda: 'Quién factura los honorarios en ARCA y su certificado.', vista: <Emisores /> },
  gastosAjenos: { grupo: 'Hornera', titulo: 'Gastos personales', ayuda: 'Gastos de Amancay, Lautaro, la Casa del Estudiante y la casa. No son de Hornera: no entran en liquidaciones ni en el resultado.', vista: <GastosAjenos /> },
  tarjetas: { grupo: 'Hornera', titulo: 'Tarjetas', ayuda: 'Resúmenes de Visa y Mastercard contra los gastos: cada consumo con su gasto, personal o ignorado, para que nada se cuente dos veces ni quede afuera.', vista: <Tarjetas /> },
  deptos: { grupo: 'Datos', titulo: 'Deptos', ayuda: 'Los deptos que administra Hornera, con su dueño y estado. En Ficha: servicios, claves, contactos y notas.', vista: <Deptos /> },
  liquidacion: { grupo: 'Datos/Propiedades', titulo: 'Liquidación', ayuda: 'Lo que le corresponde a cada propietario. Al cerrar el mes queda guardado.', vista: <Liquidacion /> },
  transferencias: { grupo: 'Datos/Propiedades', titulo: 'Transferencias', ayuda: 'Qué se le paga a cada propietario de un mes cerrado y la lista para el banco.', vista: <Transferencias /> },
  historial: { grupo: 'Datos/Propiedades', titulo: 'Historial', ayuda: 'Pagos a cada propietario mes a mes: lo liquidado, lo pagado y lo pendiente.', vista: <Historial /> },
  propietarios: { grupo: 'Datos/Propiedades', titulo: 'Propietarios', ayuda: 'Dueños de los deptos y en qué moneda se les liquida.', vista: <Propietarios /> },
  stays: { grupo: 'Herramientas', titulo: 'Stays', ayuda: 'Trae reservas y pagos del mes desde Stays.', vista: <Stays /> },
  importar: { grupo: 'Herramientas', titulo: 'Importar Excel', ayuda: 'Carga un mes desde el Google Sheet de liquidaciones, o los gastos varios del mes abierto.', vista: <Importar /> },
  telegram: { grupo: 'Herramientas', titulo: 'Gastos por Telegram', ayuda: 'El bot al que los chicos mandan los gastos: quién puede cargar y lo que llegó en el mes.', vista: <Telegram /> },
  auditoria: { grupo: 'Herramientas', titulo: 'Auditoría', ayuda: 'Quién cambió qué en el mes: cada PC, con lo que cambió.', vista: <Auditoria /> },
  terminales: { grupo: 'Herramientas', titulo: 'Terminales', ayuda: 'Otras PCs de la oficina conectadas a esta.', vista: <Terminales /> }, // solo en la PC servidor
  asistente: { grupo: 'Herramientas', titulo: 'Asistente', ayuda: 'API key de Anthropic y modelo del asistente con IA.', vista: <ConfigAsistente /> }, // solo en la PC servidor
  copias: { grupo: 'Herramientas', titulo: 'Copias de seguridad', ayuda: 'Dónde se guardan las copias de la base y las últimas que se hicieron.', vista: <Copias /> }, // solo en la PC servidor
};
type Seccion = keyof typeof secciones;
const SOLO_SERVIDOR = ['terminales', 'copias', 'asistente'];

export function App() {
  const { token } = theme.useToken();
  const [seccion, setSeccion] = useState<Seccion>('resumen');
  const [version, setVersion] = useState('');
  const [local, setLocal] = useState(false);
  const [emparejar, setEmparejar] = useState(false);
  const [asistente, setAsistente] = useState(false);
  // Ancho del panel del asistente: lo cambia el usuario arrastrando el borde y queda guardado en esta PC.
  const [anchoAsistente, setAnchoAsistente] = useState(() => {
    try { return Number(localStorage.getItem('anchoAsistente')) || 420; } catch { return 420; }
  });
  useEffect(() => {
    try { localStorage.setItem('anchoAsistente', String(anchoAsistente)); } catch { /* sin storage: vuelve a 420 */ }
  }, [anchoAsistente]);
  // Al cambiar el tamaño de la ventana se recalcula el tope del panel (anchoPanel, abajo).
  const [, setVentana] = useState(0);
  useEffect(() => {
    const alCambiar = () => setVentana((n) => n + 1);
    window.addEventListener('resize', alCambiar);
    return () => window.removeEventListener('resize', alCambiar);
  }, []);
  const [refresco, setRefresco] = useState(0);
  const [conexion, setConexion] = useState<'ok' | 'cortada' | 'volvio'>('ok');
  useEffect(() => {
    const alCortarse = () => setConexion('cortada');
    window.addEventListener('hornera:sin-conexion', alCortarse);
    return () => window.removeEventListener('hornera:sin-conexion', alCortarse);
  }, []);
  // Cortada: se prueba cada 3 s; al volver, aviso unos segundos. No se recarga la pantalla: se perdería lo que se estaba escribiendo.
  useEffect(() => {
    if (conexion === 'ok') return;
    if (conexion === 'volvio') {
      const t = setTimeout(() => setConexion('ok'), 5000);
      return () => clearTimeout(t);
    }
    const t = setInterval(() => fetch('/api/estado').then((r) => r.ok && setConexion('volvio'), () => {}), 3000);
    return () => clearInterval(t);
  }, [conexion]);
  useEffect(() => {
    // fetch directo: el 401 de una terminal sin emparejar se distingue de cualquier otro error.
    fetch('/api/estado').then(async (r) => {
      if (r.status === 401) return setEmparejar(true);
      const e = await r.json();
      setVersion(e.version);
      setLocal(e.local);
    }, () => {});
  }, []);
  useEffect(() => {
    // Ctrl+K abre y cierra el asistente desde cualquier pantalla.
    const alTeclear = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setAsistente((a) => !a);
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, []);
  if (emparejar) return <Emparejar />;

  const visibles = Object.entries(secciones).filter(([key]) => local || !SOLO_SERVIDOR.includes(key));
  // grupo 'Datos/Propiedades': submenú Propiedades dentro del grupo DATOS.
  const grupos = [...new Set(visibles.map(([, s]) => s.grupo.split('/')[0]))];
  const items = grupos.flatMap((g): MenuProps['items'] & object => {
    const hijos: { key: string; label: string; children?: { key: string; label: string }[] }[] = [];
    for (const [key, s] of visibles) {
      const [grupo, sub] = s.grupo.split('/');
      if (grupo !== g) continue;
      if (!sub) { hijos.push({ key, label: s.titulo }); continue; }
      let menu = hijos.find((h) => h.key === `sub-${sub}`);
      if (!menu) hijos.push(menu = { key: `sub-${sub}`, label: sub, children: [] });
      menu.children!.push({ key, label: s.titulo });
    }
    return g ? [{ type: 'group' as const, key: g, label: <span style={{ fontWeight: 600, letterSpacing: 0.5 }}>{g.toUpperCase()}</span>, children: hijos }] : hijos;
  });
  const actual = secciones[seccion];
  // El panel nunca deja la pantalla con menos de 560 px (+ 200 del menú); lo guardado no se toca, vuelve si la ventana crece.
  const maxPanel = Math.max(360, window.innerWidth - 760);
  const anchoPanel = Math.min(anchoAsistente, maxPanel);
  mesVisto.valor = ''; // la pantalla con selector de mes lo vuelve a escribir al dibujarse
  return (
    <Layout style={{ minHeight: '100vh' }}>
      {/* sticky: el menú queda a mano al bajar por tablas largas */}
      <Layout.Sider width={200} style={{ position: 'sticky', top: 0, height: '100vh', overflow: 'auto' }}>
        <Typography.Title level={4} style={{ padding: '16px 24px', margin: 0, color: colores.menuTitulo }}>Hornera</Typography.Title>
        <Menu theme="dark" mode="inline" defaultOpenKeys={['sub-Propiedades']} selectedKeys={[seccion]} onClick={(e) => setSeccion(e.key as Seccion)} items={items} />
        <Typography.Link onClick={() => setAsistente(true)} style={{ display: 'block', padding: '16px 24px 0', color: colores.menuLink }}>Asistente con IA</Typography.Link>
        {/* Lo abre electron/main.ts (setWindowOpenHandler) con la copia del manual de esta PC. */}
        <Typography.Link href="/manual.pdf" target="_blank" style={{ display: 'block', padding: '16px 24px 0', color: colores.menuLink }}>Manual de usuario</Typography.Link>
        <Typography.Text style={{ display: 'block', padding: '8px 24px 16px', color: colores.menuVersion }}>v{version}</Typography.Text>
      </Layout.Sider>
      {/* marginRight: con el asistente abierto la pantalla se corre a su lado en vez de quedar tapada */}
      <Layout.Content style={{ padding: '24px 28px', minWidth: 0, marginRight: asistente ? anchoPanel : 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
          <Typography.Title level={3} style={{ margin: '0 0 4px' }}>{actual.titulo}</Typography.Title>
          <Space size="small">
            <Campanita irA={(s) => s in secciones && setSeccion(s as Seccion)} />
            <Button type={asistente ? 'primary' : 'default'} title="Ctrl+K" onClick={() => setAsistente((a) => !a)}>✦ Asistente</Button>
          </Space>
        </div>
        <Typography.Paragraph style={{ marginBottom: 20, color: token.colorTextSecondary }}>{actual.ayuda}</Typography.Paragraph>
        {/* key: estado nuevo por sección, y al guardar algo desde el asistente (ponytail: se vuelve a montar y relee todo) */}
        {conexion === 'cortada' && <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          title="Sin conexión con el servidor. Se sigue intentando solo; lo que no se guardó, hay que volver a guardarlo cuando vuelva." />}
        {conexion === 'volvio' && <Alert type="success" showIcon style={{ marginBottom: 16 }} title="Volvió la conexión con el servidor." />}
        <div key={`${seccion}-${refresco}`}>{actual.vista}</div>
      </Layout.Content>
      <PanelAsistente abierto={asistente} alCerrar={() => setAsistente(false)} ancho={anchoPanel} maxAncho={maxPanel} alRedimensionar={setAnchoAsistente} pantalla={actual.titulo} alGuardar={() => setRefresco((n) => n + 1)} />
    </Layout>
  );
}
