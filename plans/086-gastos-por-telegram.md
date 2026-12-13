# Plan 086: Gastos por Telegram (bot propio con IA dentro de Hornera)

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected
> result before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise.
> Commit + push al cerrar **cada paso** (skill `commit-version`: minor en el paso 1 que agrega la función, patch en el resto
> salvo el paso 5, minor). Al terminar, actualizar la fila de este plan en `plans/README.md`.
>
> **Drift check (run first)**: `git log --oneline -3 -- server/importador/gastos.ts server/adjuntos.ts server/ia/asistente.ts`
> Escrito sobre v0.65.1 (`bdafb45`). Si `importarGastos` ya no tiene el bucle `filas.forEach` con `crearGastoAjeno` /
> `crearMovimiento`, o `almacenClave` ya no sale de `asistente-ia`, STOP.

## Status

- **Priority**: P2
- **Effort**: L
- **Risk**: MEDIUM (entra plata sin que nadie la tipee en la app; se mitiga con autorizados, auditoría y respuesta del bot)
- **Depends on**: —
- **Category**: feature
- **Planned at**: v0.65.1 (`bdafb45`), 2026-12-13

## Why this matters

Hoy los chicos mandan los gastos de los deptos a un bot de WhatsApp que armó otra persona (no se sabe cuál). El bot escribe en
una hoja del Excel viejo de balances, que se quiere abandonar, y después alguien descarga ese Excel y lo importa
(`/api/importar/gastos`, `server/importador/gastos.ts`). Se decidió (2026-12-13):

- **Canal**: Telegram (gratis, sin trámite con Meta). Un bot creado con @BotFather.
- **Dónde corre**: dentro de Hornera, en la PC **servidor** (la de Renzo para desarrollar, después la de la oficina). Sin n8n:
  en la misma PC solo sumaría una instalación, un túnel y reglas duplicadas.
- **Mensajes**: texto libre ("pagué 12000 al plomero en PELL3"), interpretado con Claude. Foto opcional del comprobante.
- **Sin confirmación en la app** (memoria "menos confirmaciones"): el gasto entra directo como lo hace el importador, queda
  auditado y se corrige o anula en Movimientos / Gastos personales. El bot siempre contesta qué anotó.

## Decisiones de diseño

1. **Long polling, no webhook.** `getUpdates` con `timeout=30` desde el proceso principal del servidor: no necesita dirección
   pública. El `offset` se guarda en `configuracion` (`telegram.offset`) **después** de procesar cada update, así un reinicio
   no repite ni pierde. Telegram guarda lo no entregado **24 h** (no se puede ampliar): con la PC apagada más tiempo se pierde.
   Decisión (2026-12-13): por ahora la PC servidor queda **siempre prendida** (Hornera ya arranca en la bandeja con Windows).
   A la larga va un intermediario en la nube (ver "Fuera de alcance"): por eso `arrancarBot` recibe la **fuente de updates**
   inyectada (`{ traer(offset) }`; hoy `getUpdates`), y cambiar de fuente no toca `procesarUpdate`, la carga ni la pantalla.
2. **Un solo consumidor por bot.** Telegram da `409 Conflict` si dos PC hacen `getUpdates` con el mismo token. Para desarrollar
   se usa **otro bot** (otro token) que el de la oficina. Un 409 se muestra en la pantalla como "este bot está abierto en otra PC".
3. **Token cifrado** con `almacenClave(join(userData, 'telegram.key'), safeStorage)` de `asistente-ia`, igual que
   `anthropic.key` (`electron/main.ts:135`). Fuera de la base y de los backups. La API key de Anthropic es **la misma** del
   asistente: si no está cargada, el bot contesta "No puedo anotar todavía: falta configurar la IA en la oficina".
4. **Autorizados.** Solo cargan los contactos autorizados en la app. Alguien desconocido que escribe queda como `pendiente`
   (con su nombre de Telegram) y el bot le contesta "Te anoté para que la oficina te habilite". En la pantalla se autoriza o
   se bloquea con un botón. Nunca se carga nada de un no autorizado.
5. **Una regla de carga para Excel y Telegram.** El cuerpo de la fila de `importarGastos` (alias, BBVA, ajenos, adelanto,
   código desconocido, repetidos por `origen`, aviso de tarjeta) se extrae a una función y la usan los dos. `origen` del
   bot: `telegram:<chat_id>:<message_id>:<n>` (n = orden del gasto dentro del mensaje, como en el Excel).
6. **IA: una llamada por mensaje, salida estructurada** (herramienta `strict` única, como `server/ia/herramientas.ts`).
   Modelo barato fijo: el más chico de `MODELOS` (Haiku). Entra: texto + foto (si hay), fecha de hoy, meses abiertos, códigos
   de depto (`SELECT codigo FROM depto` activos), `CODIGOS_AJENOS` y la regla de adelantos. Sale:
   `{ gastos: [{ fecha, codigo, descripcion, monto }], pregunta: string | null }`. Si falta un dato, `gastos` vacío y
   `pregunta` ("¿De qué depto es?"): el bot la manda y guarda el mensaje como `pregunta`. El siguiente mensaje del mismo
   contacto dentro de 30 min se interpreta **junto** con el anterior (los dos textos + la foto).
   Antes de escribir el código, leer la skill `claude-api` (salida estructurada, imágenes, errores).
7. **Comprobante.** La foto más grande del mensaje (`getFile` → descarga) se guarda con `guardarAdjunto` y se vincula al
   movimiento (`vincularAdjunto`). Un mensaje con varios gastos la vincula al primero. Los gastos ajenos no tienen adjunto
   (`adjunto.movimiento_id` es solo de movimientos): queda en el registro del mensaje. ponytail: sin PDF por Telegram (los
   documentos se ignoran con aviso) hasta que alguien lo pida.
8. **Registro de mensajes** en la base: qué llegó, de quién, qué se anotó, qué falló y cuánto costó la IA. Es lo que la
   oficina mira para controlar, y lo que permite reintentar un mensaje que falló (botón "Reintentar").

## Avisos al usuario (van al manual)

- Si el bot no contesta "Anotado…", el gasto **no** entró: volver a mandarlo más tarde.
- La PC servidor tiene que estar siempre prendida con Hornera abierta (o en la bandeja), sin suspenderse: el manual explica
  cómo poner "Suspender: nunca" en Windows. Mensajes de más de 24 h con la PC apagada se pierden.
- "Deshacer" no existe por Telegram: se anula en la app (Movimientos o Gastos personales).

## Steps

### Step 1: Extraer la carga de un gasto del importador

En `server/importador/gastos.ts`, mover el cuerpo de la fila (desde normalizar el código hasta `crearMovimiento`) a
`export function cargarGasto(db, g: { fecha, codigo, descripcion, monto, otro?, origen, adjuntoId? }, ctx)` que devuelve
`{ resultado: 'importado' | 'repetido' | 'ajeno' | 'anterior' | 'rechazado', movimientoId?, aviso? }`. `ctx` lleva lo que hoy
se calcula una vez antes del bucle (meses abiertos, primero, deptos, sentencias preparadas). `importarGastos` arma el
`ReporteGastos` con esos resultados: **mismo comportamiento, mismos textos de aviso**.

**Verify**: `node --test server/importador/*.test.ts server/app.test.ts` → mismos pasan/skip que antes del cambio
(anotar los números antes de tocar). `npm run typecheck` → exit 0.

### Step 2: Esquema

`schema.sql` + migración en `MIGRACIONES` (`server/db.ts`) + `schema.check.mjs`, juntos:

```sql
CREATE TABLE contacto_telegram (
    id          INTEGER PRIMARY KEY,           -- user id de Telegram
    nombre      TEXT    NOT NULL,              -- first_name + last_name / username, para reconocerlo
    estado      TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','autorizado','bloqueado')),
    creado_en   TEXT    NOT NULL
) STRICT;

CREATE TABLE mensaje_telegram (
    id          INTEGER PRIMARY KEY,
    update_id   INTEGER NOT NULL UNIQUE,       -- un update no se procesa dos veces
    chat_id     INTEGER NOT NULL,
    message_id  INTEGER NOT NULL,
    contacto_id INTEGER NOT NULL REFERENCES contacto_telegram(id),
    texto       TEXT,
    adjunto_id  INTEGER REFERENCES adjunto(id) ON DELETE SET NULL,
    estado      TEXT    NOT NULL CHECK (estado IN ('cargado','pregunta','rechazado','error','ignorado')),
    respuesta   TEXT,                          -- lo que contestó el bot
    error       TEXT,
    costo_usd   REAL,
    creado_en   TEXT    NOT NULL
) STRICT;
CREATE INDEX ix_mensaje_telegram_contacto ON mensaje_telegram(contacto_id, creado_en);
```

`purgarAdjuntos` no debe borrar el adjunto de un mensaje `error`/`pregunta` (todavía sin movimiento): agregar
`AND id NOT IN (SELECT adjunto_id FROM mensaje_telegram WHERE adjunto_id IS NOT NULL AND estado IN ('error','pregunta'))`.

**Verify**: `npm test` → pasa, incluido `schema.check.mjs`. Test de migración: una base de la versión anterior abre y tiene
las dos tablas.

### Step 3: El bot (servidor, sin Electron)

`server/telegram.ts`, todo inyectable para testear (`fetch` y `ClienteIa`):

- `clienteTelegram(token, fetch)`: `getUpdates(offset)`, `sendMessage(chat_id, texto, reply_to)`, `descargarFoto(file_id)`.
  Errores de Telegram como `Error` con el `description` que manda la API; el 409 con un texto propio.
- `interpretar(cliente, db, { textos, foto })`: la llamada del punto 6. Valida la salida: fecha ISO de un mes abierto o
  anterior, monto > 0, código que exista o esté en `CODIGOS_AJENOS`/`INT`; lo que no pasa se convierte en `pregunta`.
- `procesarUpdate(db, update, deps)`: contacto (alta como `pendiente` si no existe) → si no está autorizado contesta y
  registra `ignorado` → si está autorizado interpreta, carga con `cargarGasto` (cada gasto en su `origen`), guarda la foto,
  registra el mensaje y contesta:
  - cargado: `Anotado: $ 12.000 · PELL3 · plomero (diciembre)`; varios gastos, uno por renglón;
  - repetido: `Ese ya estaba anotado.`;
  - mes cerrado / anterior: `Diciembre ya está cerrado: avisale a la oficina.` (estado `rechazado`);
  - error de IA o sin key: `No pude anotarlo, la oficina lo va a revisar.` (estado `error`, con el error).
  Formato de plata: el mismo de `pesos` en `src/api.ts` (copiar la función al servidor si no hay una; no importar de `src/`).
- `arrancarBot(db, deps)`: bucle `getUpdates` → `procesarUpdate` en orden → `telegram.offset = update_id + 1`. Si falla la
  red, espera 10 s y reintenta; si da 401 (token malo) o 409, para y deja el error en un estado que lee la ruta de estado.
  Devuelve `{ detener(), estado() }`.
- `reintentar(db, mensajeId, deps)`: vuelve a procesar un mensaje en `error` con su texto y foto guardados.

**Tests** (`server/telegram.test.ts`, con fetch y `clienteGuion`/`ClienteIa` falsos, datos ficticios):
1. Desconocido escribe → queda `pendiente`, no se crea movimiento, el bot le contesta.
2. Autorizado: "pagué 12000 plomero PELL3" → un movimiento `Gastos varios` de −1.200.000 centavos en el mes abierto, con
   `origen = telegram:…:1`, y la respuesta "Anotado: …".
3. Mismo update dos veces → un solo movimiento (`update_id` UNIQUE + `origen`).
4. Código ajeno (CASA) → `gasto_ajeno`, no movimiento.
5. IA devuelve pregunta → estado `pregunta`; el siguiente mensaje "PELL3" del mismo contacto carga con los dos textos.
6. Fecha de un mes cerrado → `rechazado`, nada cargado.
7. IA tira error → `error`; `reintentar` con la IA sana → `cargado`.
8. Monto negativo o código inventado que devuelve la IA → no se carga, pasa a pregunta.
9. Foto → adjunto vinculado al movimiento.
10. `offset` guardado: después de procesar, `telegram.offset` = último `update_id` + 1.

**Verify**: `node --test server/telegram.test.ts` → todos pasan. `npm run typecheck` → exit 0.

### Step 4: Arranque, token y rutas

- `electron/main.ts`: `almacenClaveTelegram()` como `almacenClaveIa`. Solo en rol **servidor**: si hay token, `arrancarBot`
  después de `crearApp`; se detiene al salir. Guardar o borrar el token reinicia el bot.
- `server/app.ts` (escrituras solo en la PC servidor, como la key de Anthropic):
  - `GET /api/telegram` → `{ configurado, nombreBot, estado: 'andando' | 'detenido' | 'error', error, ultimoMensaje }`;
  - `PUT /api/telegram/token` (valida con `getMe` antes de guardar) y `DELETE /api/telegram/token`;
  - `GET /api/telegram/contactos`, `PUT /api/telegram/contactos/:id` `{ estado }`;
  - `GET /api/telegram/mensajes?mes=` y `POST /api/telegram/mensajes/:id/reintentar`.
  - Auditar con `auditar` el cambio de token (sin el valor) y de estado de un contacto.
- Tests en `server/app.test.ts`: escritura desde terminal → 403; token inválido → error de `getMe`, no se guarda.

**Verify**: `npm test` → pasa. A mano con un bot de prueba (`npx electron . --user-data-dir=<carpeta temporal>`): cargar el
token, escribir al bot desde el celular → aparece como pendiente → autorizar → "pagué 5000 limpieza vidrios <depto de la
base de prueba>" → contesta "Anotado" y el movimiento está en Movimientos con el comprobante si se mandó foto.

### Step 5: Pantalla "Telegram"

`src/Telegram.tsx`, en el menú junto a Importar (skill `modales` para la ventana del token; reglas de `src/tema.ts`):

- Arriba: estado del bot (andando / detenido / error con el texto) y botón "Configurar bot" (ventana: cómo crear el bot con
  @BotFather en 3 pasos, campo del token, Guardar / Quitar). Si falta la API key de Anthropic, aviso con enlace al asistente.
- **Contactos**: tabla nombre / estado / desde, con Autorizar y Bloquear. Los pendientes primero y resaltados.
- **Mensajes del mes**: fecha y hora, quién, texto, qué se anotó (enlace al movimiento), estado con etiqueta de color,
  ver comprobante, "Reintentar" en los `error`.
- Desde una terminal se ve todo pero los botones de escritura dan el mensaje de "solo en la PC servidor" (como Asistente).

**Verify**: `npm run typecheck` y `npm test` (incluye `src/estilos.test.ts`) → pasan. A mano: el recorrido del paso 4 desde la pantalla.

### Step 6: Manual y guía de pruebas

- `manual/manual.html`: capítulo "Gastos por Telegram": crear el bot, configurarlo, autorizar a los chicos, qué escribir
  (ejemplos con datos ficticios), los tres avisos de arriba. Agregar contactos y mensajes de ejemplo a `manual/seed.ts`.
- `GUIA-PRUEBAS.md`: el recorrido del paso 4, más PC apagada < 24 h (al prender, entra) y el 409 con dos PC.
- Capturas y PDF: al final de la tanda (memoria "capturas al final").

**Verify**: `npm test` → pasa.

## STOP conditions

- Los tests del importador cambian de resultado después del paso 1.
- El modelo chico de `MODELOS` no acepta imágenes o salida `strict`: parar y preguntar qué modelo usar.
- Hace falta una dependencia nueva para Telegram (no debería: es `fetch` contra `https://api.telegram.org`).

## Fuera de alcance (anotado para después)

- **Intermediario en la nube (plan siguiente, decidido a futuro)**: un Cloudflare Worker (plan gratis) recibe el webhook de
  Telegram, guarda cada update (KV o D1) y contesta "Recibido, se anota cuando la oficina esté conectada". Hornera lee del
  Worker con una clave propia en vez de `getUpdates`, y al procesar le avisa para borrar. Saca el límite de 24 h (fines de
  semana largos, cortes de luz). Solo cambia la fuente de updates del punto 1.

- WhatsApp oficial o n8n en la nube: cambia solo la entrada; `cargarGasto` y la pantalla quedan.
- Que el bot consulte cosas ("¿cuánto se gastó en PELL3 este mes?"): sería usar el asistente por Telegram.
- Anular por Telegram, PDF como comprobante, notificar a la oficina cuando entra un pendiente.
- Dejar de usar el importador de Excel de gastos: queda hasta que el bot reemplace del todo al de WhatsApp.
