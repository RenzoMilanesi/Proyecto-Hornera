// Proceso principal. La PC es servidor (abre la base, levanta la API en la red, hace backups y
// muestra la ventana) o terminal (solo una ventana con la app de otra PC servidor, fase 5d).
// En desarrollo, Vite corre como middleware del mismo Express (un solo puerto, con HMR).
import { app, BrowserWindow, dialog, Menu, net, safeStorage, session, shell, Tray } from 'electron';
import express from 'express';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { abrirDb } from '../server/db.ts';
import { crearApp, type AlmacenCredenciales, type GeneradorPdf, type OpcionesTelegram } from '../server/app.ts';
import type { AlmacenClaveIa } from '../server/ia/asistente.ts';
import { almacenClave } from 'asistente-ia';
import type { Mailer } from '../server/mails.ts';
import nodemailer from 'nodemailer';
import type { AlmacenClaves } from '../server/emisores.ts';
import { aplicarRestauracion, respaldar, type Sistema } from '../server/backup.ts';

const PUERTO = 4310;
// Escucha en la red para las terminales; desde otra PC la API exige emparejar (server/terminales.ts).
const HOST = '0.0.0.0';
const ORIGEN_LOCAL = `http://127.0.0.1:${PUERTO}`;
const RAIZ = join(import.meta.dirname, '..');
const BACKUP_CADA_MS = 6 * 60 * 60 * 1000;

// ---- Rol de la PC, en rol.json (userData). Una terminal guarda además la dirección del servidor.
interface Rol { rol: 'servidor' | 'terminal'; servidor?: string }
const rutaRol = () => join(app.getPath('userData'), 'rol.json');
const guardarRol = (r: Rol) => writeFileSync(rutaRol(), JSON.stringify(r));

async function rolDeEstaPc(): Promise<Rol> {
  try {
    return JSON.parse(readFileSync(rutaRol(), 'utf8'));
  } catch { /* primera vez */ }
  // Una instalación que ya tiene la base es el servidor (las de antes de la fase 5d): no se pregunta.
  let rol: Rol = { rol: 'servidor' };
  if (!existsSync(join(app.getPath('userData'), 'hornera.db'))) {
    const { response } = await dialog.showMessageBox({
      type: 'question', title: 'Hornera', message: '¿Qué es esta PC?',
      detail: 'El servidor guarda los datos. Una terminal usa los datos de otra PC servidor de la red local.',
      buttons: ['Servidor (los datos están acá)', 'Terminal (se conecta a otra PC)'], defaultId: 0, cancelId: 0,
    });
    if (response === 1) rol = { rol: 'terminal' };
  }
  guardarRol(rol);
  return rol;
}

// Manual de usuario: viaja dentro del instalador (extraResources). Cada PC abre su copia, también una terminal.
const MANUAL = app.isPackaged ? join(process.resourcesPath, 'manual.pdf') : join(RAIZ, 'manual', 'Manual de usuario Hornera.pdf');

let principal: BrowserWindow | undefined;
function mostrarPrincipal() {
  if (!principal) return;
  if (principal.isMinimized()) principal.restore();
  principal.show();
  principal.focus();
}

// La ventana solo muestra la app: sin ventanas nuevas, sin permisos. Navegar fuera, lo decide cada rol.
// Excepciones: el link /manual.pdf abre el manual con el visor de PDF de Windows, y un comprobante
// (/api/adjuntos/:id del mismo servidor) se ve en una ventana aparte que no navega ni abre nada.
function crearVentana(mostrar = true) {
  const ventana = new BrowserWindow({ show: mostrar, width: 1280, height: 800, title: 'Hornera', autoHideMenuBar: true });
  principal = ventana;
  ventana.webContents.on('did-create-window', (hija, { url: abierta }) => {
    hija.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // La carga inicial del comprobante también pasa por will-navigate: solo esa se deja.
    hija.webContents.on('will-navigate', (e, url) => { if (url !== abierta) e.preventDefault(); });
  });
  ventana.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url)) {
      const u = new URL(url);
      if (u.origin === new URL(ventana.webContents.getURL()).origin && /^\/api\/adjuntos\/\d+$/.test(u.pathname)) {
        return { action: 'allow', overrideBrowserWindowOptions: { title: 'Comprobante', autoHideMenuBar: true, width: 900, height: 1000 } };
      }
    }
    // openPath no tira: devuelve el error como texto ('' si abrió).
    if (URL.canParse(url) && new URL(url).pathname === '/manual.pdf') {
      shell.openPath(MANUAL).then((error) => {
        if (error) dialog.showErrorBox('Manual de usuario', `No se pudo abrir el manual (${MANUAL}): ${error}`);
      });
    }
    return { action: 'deny' };
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permiso, responder) => responder(false));
  if (mostrar) ventana.maximize();
  else ventana.once('show', () => ventana.maximize());
  return ventana;
}

// Credenciales de Stays cifradas con DPAPI de Windows: solo las descifra este
// usuario en esta PC. Archivo aparte de la base, así no viajan en los backups.
function almacenCredenciales(): AlmacenCredenciales {
  const ruta = join(app.getPath('userData'), 'stays.cred');
  return {
    leer() {
      if (!existsSync(ruta)) return null;
      try {
        return JSON.parse(safeStorage.decryptString(readFileSync(ruta)));
      } catch (e) {
        // Cifrado por otro usuario u otra PC (carpeta copiada): se vuelve a pedir la clave.
        console.error('No se pudieron leer las credenciales de Stays:', e);
        return null;
      }
    },
    guardar(c) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite cifrar la clave en esta PC.');
      writeFileSync(ruta, safeStorage.encryptString(JSON.stringify(c)));
    },
  };
}

// Clave privada del certificado de ARCA de cada emisor, cifrada igual que la de Stays: un archivo
// por CUIT, fuera de la base y de los backups. Sin cifrado disponible no se guarda (nunca en claro).
function almacenClaves(): AlmacenClaves {
  const ruta = (cuit: string) => join(app.getPath('userData'), `arca-${cuit.replace(/\D/g, '')}.key`);
  return {
    leer(cuit) {
      if (!existsSync(ruta(cuit))) return null;
      try {
        return safeStorage.decryptString(readFileSync(ruta(cuit)));
      } catch (e) {
        console.error('No se pudo leer la clave de ARCA:', e);
        return null;
      }
    },
    guardar(cuit, keyPem) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite cifrar la clave en esta PC.');
      writeFileSync(ruta(cuit), safeStorage.encryptString(keyPem));
    },
  };
}

// API key de Anthropic del asistente (plan 061), cifrada igual que la de Stays: fuera de la base y de los backups.
const almacenClaveIa = (): AlmacenClaveIa => almacenClave(join(app.getPath('userData'), 'anthropic.key'), safeStorage);

// Token del bot de gastos por Telegram (plan 086), cifrado como la key de Anthropic: fuera de la base y de los backups.
function tokenTelegram(): OpcionesTelegram['token'] {
  const ruta = join(app.getPath('userData'), 'telegram.key');
  return {
    leer() {
      if (!existsSync(ruta)) return null;
      try {
        return safeStorage.decryptString(readFileSync(ruta));
      } catch (e) {
        console.error('No se pudo leer el token de Telegram:', e);
        return null;
      }
    },
    guardar(t) {
      if (t == null) { rmSync(ruta, { force: true }); return; }
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite cifrar el token en esta PC.');
      writeFileSync(ruta, safeStorage.encryptString(t));
    },
  };
}

// Cuenta de Gmail de los mails a propietarios (plan 084): usuario + contraseña de aplicación, cifrados como la key de Anthropic.
function mailer(): Mailer {
  const ruta = join(app.getPath('userData'), 'gmail.key');
  return {
    cuenta: {
      leer() {
        if (!existsSync(ruta)) return null;
        try {
          return JSON.parse(safeStorage.decryptString(readFileSync(ruta)));
        } catch (e) {
          console.error('No se pudo leer la cuenta de Gmail:', e);
          return null;
        }
      },
      guardar(c) {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite cifrar la contraseña en esta PC.');
        writeFileSync(ruta, safeStorage.encryptString(JSON.stringify(c)));
      },
    },
    async enviar(c, m) {
      const t = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: c.usuario, pass: c.clave },
        connectionTimeout: 20_000, socketTimeout: 60_000 });
      try {
        await t.sendMail({ from: c.usuario, ...m });
      } finally {
        t.close();
      }
    },
  };
}

// PDF de la hoja de un depto: la vista imprimible de la app en una ventana oculta + printToPDF.
// La vista marca document.body.dataset.listo ('1' o el mensaje de error) cuando terminó de cargar.
function generadorPdf(origen: string): GeneradorPdf {
  return {
    async generar(ruta) {
      const ventana = new BrowserWindow({ show: false, width: 900, height: 1200 });
      try {
        await ventana.loadURL(origen + ruta);
        let estado: string | undefined;
        for (let i = 0; i < 150 && !estado; i++) {
          estado = await ventana.webContents.executeJavaScript('document.body.dataset.listo');
          if (!estado) await new Promise((ok) => setTimeout(ok, 100));
        }
        if (estado !== '1') throw new Error(`No se pudo armar la hoja: ${estado ?? 'tardó demasiado'}`);
        return await ventana.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      } finally {
        ventana.destroy();
      }
    },
    carpeta: (mes) => join(app.getPath('documents'), 'Hornera', 'Liquidaciones', mes),
    abrir: (ruta) => { shell.openPath(ruta); },
  };
}

async function iniciarServidor() {
  const rutaDb = join(app.getPath('userData'), 'hornera.db');
  aplicarRestauracion(rutaDb); // restaurar o borrar todo, pedido antes de reiniciar
  const db = abrirDb(rutaDb);
  const carpetaBackups = join(app.getPath('userData'), 'backups');
  const filtros = [{ name: 'Base de Hornera', extensions: ['db'] }];
  const sistema: Sistema = {
    rutaDb,
    elegirArchivo: async (carpeta) => (await dialog.showOpenDialog({ title: 'Elegir la copia a restaurar', defaultPath: carpeta, filters: filtros, properties: ['openFile'] })).filePaths[0],
    guardarComo: async (nombre) => (await dialog.showSaveDialog({ title: 'Guardar una copia de la base', defaultPath: join(app.getPath('documents'), nombre), filters: filtros })).filePath || undefined,
    // Sin --oculto: tras restaurar (abierta desde la bandeja) la ventana tiene que volver a verse.
    reiniciar: () => { app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--oculto') }); app.quit(); },
  };
  const api = crearApp(db, app.getVersion(), { credenciales: almacenCredenciales(), claves: almacenClaves(), pdf: generadorPdf(ORIGEN_LOCAL), desarrollo: !app.isPackaged, carpetaBackups, sistema, claveIa: almacenClaveIa(), mail: mailer(), telegram: { token: tokenTelegram() } });
  const http = createServer(api);

  if (app.isPackaged) {
    api.use(express.static(join(RAIZ, 'dist')));
  } else {
    const { createServer: crearVite } = await import('vite');
    // allowedHosts: el Host ya lo filtra la API (crearApp); así una terminal también anda en desarrollo.
    const vite = await crearVite({ root: RAIZ, server: { middlewareMode: true, hmr: { server: http }, allowedHosts: true }, appType: 'spa' });
    api.use(vite.middlewares);
  }
  const ocupado = `El puerto ${PUERTO} ya está en uso: hay otra Hornera abierta en esta PC (¿la instalada y la de desarrollo?). Cerrala y volvé a abrir.`;
  // stack = el texto: el diálogo de "no pudo iniciar" muestra el stack, y acá no ayuda.
  await new Promise<void>((ok, error) => http.once('error', (e: NodeJS.ErrnoException) => error(e.code === 'EADDRINUSE'
    ? Object.assign(new Error(ocupado), { stack: ocupado }) : e)).listen(PUERTO, HOST, ok));

  const backup = (avisar: boolean) => {
    try {
      respaldar(db, carpetaBackups);
    } catch (e) {
      if (avisar) dialog.showErrorBox('Copia de seguridad', String(e instanceof Error ? e.message : e));
      else console.error(e);
    }
  };

  // Backup periódico, por si la PC se corta sin cerrar la app (luz, botón).
  // Sin diálogo: un aviso cada 6 h con la carpeta caída molesta más de lo que ayuda.
  const periodico = setInterval(() => backup(false), BACKUP_CADA_MS);

  // Backup al salir. En Windows, apagar o cerrar sesión con la app abierta no
  // emite before-quit sino session-end; ahí sin diálogo, que trabaría el apagado.
  let cerrado = false;
  const cerrar = (avisar: boolean) => {
    if (cerrado) return;
    cerrado = true;
    clearInterval(periodico);
    backup(avisar);
    db.close();
  };
  app.on('before-quit', () => cerrar(true));

  const ventana = crearVentana(!process.argv.includes('--oculto'));
  ventana.on('session-end', () => cerrar(false)); // evento de ventana, solo Windows
  enBandeja(ventana).catch(console.error);
  ventana.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== ORIGEN_LOCAL) e.preventDefault(); });
  await ventana.loadURL(ORIGEN_LOCAL);
}

// Servidor en segundo plano: cerrar la ventana la oculta y la API sigue para las terminales.
// Se sale de verdad con "Salir" de la bandeja (o al reiniciar/apagar). Al entrar a Windows arranca oculta.
let bandeja: Tray | undefined; // referencia global: si la junta el GC, el ícono desaparece
let saliendo = false;
async function enBandeja(ventana: BrowserWindow) {
  app.on('before-quit', () => { saliendo = true; });
  ventana.on('query-session-end', () => { saliendo = true; }); // apagar o cerrar sesión: no trabarlo
  let avisado = false;
  ventana.on('close', (e) => {
    if (saliendo || !bandeja) return; // sin ícono no habría forma de volver a abrirla
    e.preventDefault();
    ventana.hide();
    if (!avisado) bandeja?.displayBalloon({ title: 'Hornera sigue abierta', content: 'Las terminales siguen funcionando. Para cerrarla del todo: clic derecho en este ícono, Salir.' });
    avisado = true;
  });
  // ponytail: el ícono es el del .exe (en desarrollo, el de Electron); uno propio si se agrega al build.
  bandeja = new Tray(await app.getFileIcon(process.execPath));
  bandeja.setToolTip('Hornera (servidor)');
  bandeja.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir Hornera', click: mostrarPrincipal },
    { type: 'separator' },
    { label: 'Salir (las terminales se desconectan)', click: () => app.quit() },
  ]));
  bandeja.on('click', mostrarPrincipal);
}

// "PC-OFICINA", "192.168.0.10:4310" o "http://pc-oficina" → "http://pc-oficina:4310".
function origenServidor(texto: string) {
  const u = new URL(/^https?:\/\//.test(texto) ? texto : `http://${texto}`);
  if (!u.port) u.port = String(PUERTO);
  return u.origin;
}

// Terminal: la ventana abre la app del servidor (la interfaz y la API son las suyas, así que la
// versión de esta PC no importa). Sin servidor o si no responde, muestra terminal.html para elegirlo.
function iniciarTerminal(rol: Rol) {
  const ventana = crearVentana();
  const pantalla = join(import.meta.dirname, 'terminal.html');
  let intento = 0; // cambia al conectar o volver al formulario: corta la espera anterior
  const configurar = (error?: string) => {
    intento++;
    ventana.loadFile(pantalla, { query: { ...(error && { error }), ...(rol.servidor && { servidor: rol.servidor }) } });
  };
  // Con el servidor apagado (o la red que no deja pasar) loadURL tarda en fallar y la ventana queda en
  // blanco: mientras tanto se ve "Conectando…" y se reintenta hasta que algo responda en esa dirección.
  const conectar = async () => {
    const este = ++intento;
    const servidor = rol.servidor!;
    await ventana.loadFile(pantalla, { query: { conectando: servidor } }).catch(() => {}); // reemplazada por otra carga
    while (este === intento) {
      try {
        await net.fetch(servidor, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
        break; // cualquier respuesta sirve: un 403 lo explica did-navigate
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    if (este === intento) ventana.loadURL(servidor);
  };

  ventana.webContents.on('will-navigate', (e, url) => {
    const u = new URL(url);
    if (u.protocol !== 'file:') {
      if (u.origin !== rol.servidor) e.preventDefault();
      return;
    }
    e.preventDefault(); // el formulario de terminal.html: se resuelve acá
    if (u.searchParams.has('cambiar')) {
      configurar();
      return;
    }
    if (u.searchParams.get('rol') === 'servidor') {
      guardarRol({ rol: 'servidor' });
      app.relaunch();
      app.quit();
      return;
    }
    try {
      rol.servidor = origenServidor(u.searchParams.get('conectar')?.trim() ?? '');
    } catch {
      configurar('Esa dirección no es válida.');
      return;
    }
    guardarRol(rol);
    conectar();
  });
  ventana.webContents.on('did-fail-load', (_e, codigo, _descripcion, url, principal) => {
    // -3: navegación reemplazada por otra, no es una falla. Sin servidor (también al recargar): a esperar que vuelva.
    if (principal && codigo !== -3 && url.startsWith('http')) conectar();
  });

  // Algo responde en esa dirección pero con error (p. ej. 403 por un nombre que el servidor no
  // reconoce): sin esto la ventana queda mostrando el error, sin forma de volver a terminal.html.
  ventana.webContents.on('did-navigate', (_e, url, codigo) => {
    if (url.startsWith('http') && codigo >= 400) configurar(`El servidor ${rol.servidor} respondió con error ${codigo}. Revisá la dirección (usá el nombre que muestra Terminales en el servidor).`);
  });

  if (rol.servidor) conectar();
  else configurar();
}

async function iniciar() {
  const rol = await rolDeEstaPc();
  // Solo el servidor arranca con Windows; en desarrollo no (registraría electron.exe).
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: rol.rol === 'servidor', args: ['--oculto'] });
  if (rol.rol === 'terminal') iniciarTerminal(rol);
  else await iniciarServidor();
}

// Una sola instancia por PC: si ya está abierta (también oculta en la bandeja), la segunda la trae al frente y sale.
if (!app.requestSingleInstanceLock()) {
  // `npm run dev` comparte la carpeta de datos con la app instalada: si esa está abierta, se ve la instalada.
  console.log('Hornera ya está abierta en esta PC (¿la versión instalada?): se trae esa ventana al frente. Cerrala para abrir esta.');
  app.quit();
} else {
  app.on('second-instance', mostrarPrincipal);
  app.whenReady().then(iniciar).catch((e) => {
    dialog.showErrorBox('Hornera no pudo iniciar', String(e?.stack ?? e));
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
}
