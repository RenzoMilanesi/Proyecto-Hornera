# Plan 088: Gastos por WhatsApp (bot propio con IA, con un intermediario en la nube)

> **Instrucciones para quien lo ejecute**: seguir el plan paso a paso. Correr cada verificación y confirmar el resultado antes
> de pasar al siguiente. Si pasa algo de "STOP", parar y avisar: no improvisar. Commit + push al cerrar **cada paso**
> (skill `commit-version`). Al terminar, actualizar la fila de este plan en `plans/README.md`.
>
> **Drift check (correr primero)**: `git log --oneline -3 -- server/importador/gastos.ts server/adjuntos.ts server/db.ts`
> Escrito sobre v0.68.3 (`ff510ed`), esquema 29. Si `cargarGasto` ya no está exportada en `server/importador/gastos.ts`, o
> el esquema ya no es 29 (`VERSION_ESQUEMA` en `server/db.ts`), STOP.

## Status

- **Priority**: P2
- **Effort**: L
- **Risk**: MEDIUM (entra plata sin que nadie la tipee en la app; se mitiga con autorizados, auditoría y la respuesta del bot)
- **Depends on**: —, salvo el paso 0, que hace Renzo a mano
- **Category**: feature
- **Planned at**: v0.68.3 (`ff510ed`), 2026-12-14

## Why this matters

Los chicos mandan los gastos de los deptos a un bot de WhatsApp que armó otra persona. Ese bot escribe en una hoja del Excel
viejo de balances, que se quiere abandonar. Después alguien descarga el Excel y lo importa (`/api/importar/gastos`).

Historia de la decisión:
- **2026-12-13:** se hizo un bot por Telegram (plan 086, v0.66.0 a v0.68.1).
- **Mismo día:** se revirtió en v0.68.2, porque Hornera va a usar **WhatsApp** para todo. También van a mandarles WhatsApp a
  los huéspedes desde Stays, pero eso se configura en Stays (AutochatBnB, Guest2n) y está fuera de este plan.

Este plan rehace el bot por WhatsApp. Reusa casi todo lo de Telegram, que sigue en git:

| Pieza | Commit de dónde sale | Archivo |
|---|---|---|
| IA que interpreta el mensaje, reglas, respuestas | `6027c9d` | `server/telegram.ts` |
| Tablas | `f37ee95` | `schema.sql`, `server/db.ts`, `schema.check.mjs` |
| Pantalla | `6027c9d` | `src/Telegram.tsx` |
| Tests | `6027c9d` | `server/telegram.test.ts` |
| Rutas y guarda de "Reintentar" | `6027c9d` | `server/app.ts` |
| Token en safeStorage | `6027c9d` | `electron/main.ts` |
| Purga de adjuntos | `6027c9d` | `server/adjuntos.ts` |
| Docs | `356f652` | manual, `GUIA-PRUEBAS.md` |

Verlos con `git show 6027c9d:server/telegram.ts`. Lo que cambia es la **entrada y la salida de mensajes**.

## Cómo funciona

```
celular ──WhatsApp──► Meta ──webhook──► Worker (Cloudflare, siempre prendido) ──guarda en D1
                                           ▲   │
             Hornera (PC servidor) ──cada 10 s: trae pendientes, foto, responde, marca hecho
                                           │   ▼
celular ◄──WhatsApp── Meta ◄──Graph API── Worker (manda la respuesta)
```

- **Por qué un intermediario.** WhatsApp no tiene *long polling*: Meta solo empuja mensajes a una URL pública con HTTPS. La
  PC de la oficina no la tiene, ni conviene abrirla: la red aísla clientes (memoria "red de la oficina") y no hay IP fija.
- **El Worker guarda.** Con la PC apagada un fin de semana largo, los mensajes esperan en D1. Esto resuelve el límite de 24 h
  que tenía Telegram.
- **Los secretos de Meta viven solo en Cloudflare.** Son el token de acceso, el *app secret* y el *verify token*. Hornera
  guarda solo `{ url, clave }` del Worker, cifrado con safeStorage. El Worker descarga la foto y manda las respuestas.
- **Un solo Hornera por Worker.** Si dos PC leen del mismo Worker, se reparten los mensajes. Para desarrollar se usa **otro
  Worker** (`hornera-whatsapp-dev`, con su D1) apuntado al **número de prueba** que da Meta. Es lo mismo que pasaba con los
  dos bots de Telegram.

## Paso 0 (a mano, Renzo): cuentas y número. Sin código.

Hasta que esto esté, se pueden hacer los pasos 1 a 3 con fakes. El paso 4 necesita lo de acá.

1. **Número para el bot:** un chip nuevo, distinto del que use Stays con los huéspedes. Una vez dado de alta en la API, ese
   número deja de usarse en la app de WhatsApp del celular.
2. **Meta:**
   - Cuenta de Meta Business (portfolio comercial) a nombre de Hornera.
   - En developers.facebook.com, una app tipo **Business** con el producto **WhatsApp**.
   - Agregar el número y verificarlo por SMS.
   - Pedir el nombre visible "Hornera Gastos".
3. **Token permanente:** en la configuración del negocio, un **usuario del sistema** con un token con los permisos
   `whatsapp_business_messaging` y `whatsapp_business_management`. Anotar:
   - el token;
   - el **Phone number ID**;
   - el **App secret** (Configuración de la app → Básica).

   Guardarlos en un lugar seguro. **No** van al repo ni al chat.
4. **Precios:** confirmar en la página de precios de Meta cuánto salen hoy las respuestas dentro de la ventana de 24 h.
   - Desde octubre de 2026 hay cambios.
   - Varias fuentes dicen que los mensajes de servicio tienen un cupo mensual gratis.
   - Uso esperado: unas pocas respuestas por gasto, muy por debajo de cualquier cupo.
   - Si cada respuesta se cobra, avisar antes del paso 4.
5. **Cloudflare:** una cuenta gratis. El plan gratis alcanza: 100.000 pedidos por día; Hornera hace unos 8.640 con lectura
   cada 10 s.

## Steps

### Step 1: El Worker (`nube/whatsapp/`)

Carpeta nueva, fuera de `server/` porque no corre en Electron. Lleva tres archivos:
- `worker.ts`: TypeScript sin tipos raros; wrangler lo compila y Node lo testea con *type stripping*.
- `schema.sql`: el de D1.
- `wrangler.toml`: con `[env.dev]` para el Worker de desarrollo.

No va ninguna dependencia nueva en `package.json`. Se despliega con `npx wrangler@4 deploy` (`npx wrangler@4 deploy --env dev`
para el de desarrollo), a mano.

D1:

```sql
CREATE TABLE mensaje (
    wamid      TEXT PRIMARY KEY,          -- id del mensaje en WhatsApp: Meta reintenta webhooks, esto los deduplica
    de         TEXT NOT NULL,             -- wa_id (número) de quien escribe
    nombre     TEXT,                      -- contacts[0].profile.name
    tipo       TEXT NOT NULL,             -- text | image | otro
    texto      TEXT,                      -- text.body o image.caption
    media      BLOB,                      -- la foto, descargada al llegar (null si no hay o si pesa > 1,9 MB)
    media_tipo TEXT,
    media_error TEXT,                     -- p. ej. "foto de más de 1,9 MB"
    recibido   INTEGER NOT NULL,          -- timestamp de WhatsApp (segundos)
    avisado    INTEGER NOT NULL DEFAULT 0 -- ya se le contestó "Recibido…" por la demora
);
```

El tope de 1,9 MB es por el límite de 2 MB por fila de D1. Las fotos de WhatsApp vienen comprimidas, en general de menos de
500 KB.

Rutas (`export default { fetch, scheduled }`):

| Ruta | Qué hace |
|---|---|
| `GET /webhook` | Verificación de Meta. Si `hub.mode=subscribe` y `hub.verify_token === env.VERIFY_TOKEN`, devuelve `hub.challenge` con 200; si no, 403. |
| `POST /webhook` | Verifica `X-Hub-Signature-256` (sigue abajo). Por cada `entry[].changes[].value.messages[]` hace `INSERT OR IGNORE`. Si es `image`, descarga la foto (sigue abajo). Ignora `statuses`. Siempre 200 rápido: con un 5xx, Meta reintenta. |
| `GET /pendientes` | Clave requerida. Hasta 20 mensajes por `recibido` (`ORDER BY recibido, wamid`), sin `media`, con `tiene_media`. |
| `GET /media/:wamid` | Clave requerida. Los bytes con su `Content-Type`. |
| `POST /responder` | Clave requerida. Recibe `{ a, texto, responde_a }` y hace `POST https://graph.facebook.com/v23.0/{PHONE_NUMBER_ID}/messages` con `{ messaging_product: 'whatsapp', to: a, type: 'text', text: { body: texto }, context: { message_id: responde_a } }`. Devuelve el error de Meta tal cual si falla. Antes de escribir, confirmar la versión vigente de la Graph API. |
| `POST /hecho` | Clave requerida. Recibe `{ wamids: [] }` y los borra. |
| `GET /estado` | Clave requerida. Devuelve `{ pendientes, mas_viejo, numero }` (el número con `GET /{PHONE_NUMBER_ID}?fields=display_phone_number`). Hornera lo usa para validar la configuración. |
| `scheduled` (cron cada 5 min) | A los pendientes con más de 10 min y `avisado = 0` les manda una vez: "Recibido. Lo anoto cuando la oficina se conecte." y marca `avisado = 1`. Así nadie lo manda dos veces creyendo que no llegó. |

Detalles de cada ruta:
- **Firma:** HMAC-SHA256 del **cuerpo crudo** con `env.APP_SECRET`, comparando con `crypto.subtle.verify`, que es de tiempo
  constante. Si no coincide, 401.
- **Descarga de la foto:**
  - `GET https://graph.facebook.com/v23.0/{media_id}` con `Authorization: Bearer env.TOKEN` devuelve `{ url, mime_type, file_size }`.
  - Después, `GET url` con el mismo header.
  - Se descarga en el momento porque la URL vence; no se deja para cuando Hornera lo lea.
  - Si `file_size` supera 1,9 MB, no se descarga y se guarda `media_error`.
- **Clave:** el header `Authorization: Bearer <env.CLAVE_HORNERA>` (32 bytes al azar, que genera Renzo). La comparación es de
  tiempo constante. Sin clave, 401.

Secretos (`wrangler secret put`): `TOKEN`, `APP_SECRET`, `VERIFY_TOKEN`, `PHONE_NUMBER_ID`, `CLAVE_HORNERA`. Nunca en
`wrangler.toml`.

**Tests** (`nube/whatsapp/worker.test.ts`): sumar `"nube/**/*.test.ts"` al script `test` de `package.json`. Usan un D1 falso
hecho con `node:sqlite` en memoria (la API `prepare().bind().run()/all()/first()` es chica: un adaptador de ~20 líneas en el
test) y un `fetch` falso de Graph. Casos:
1. Verificación GET: token bueno devuelve el challenge; malo, 403.
2. POST con firma mala → 401 y nada guardado. Con firma buena → guardado.
3. El mismo webhook dos veces → una sola fila.
4. Imagen → la foto queda en `media`; con `file_size` grande queda `media_error` y nada descargado.
5. Un webhook de `statuses` → nada guardado, 200.
6. Rutas de Hornera sin clave o con clave mala → 401.
7. `pendientes` en orden y sin bytes; `hecho` borra.
8. `scheduled` avisa una sola vez a los de más de 10 min.

**Verify**: `node --test nube/whatsapp/worker.test.ts` → todos pasan. `npm test` → pasa.

### Step 2: Esquema en Hornera

Rehacer las tablas de `f37ee95` con los cambios de WhatsApp. Van juntos `schema.sql`, la migración 29→30 en `MIGRACIONES`
(`server/db.ts`) y `schema.check.mjs`. El número 30 queda libre: la migración de Telegram nunca se aplicó en ninguna base.

```sql
CREATE TABLE contacto_whatsapp (
    numero      TEXT    PRIMARY KEY,           -- wa_id, p. ej. 5493410000000
    nombre      TEXT    NOT NULL,              -- nombre de perfil de WhatsApp, para reconocerlo
    estado      TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','autorizado','bloqueado')),
    creado_en   TEXT    NOT NULL
) STRICT;

CREATE TABLE mensaje_whatsapp (
    id          INTEGER PRIMARY KEY,
    wamid       TEXT    NOT NULL UNIQUE,       -- un mensaje no se procesa dos veces
    contacto    TEXT    NOT NULL REFERENCES contacto_whatsapp(numero),
    texto       TEXT,
    adjunto_id  INTEGER REFERENCES adjunto(id) ON DELETE SET NULL,
    estado      TEXT    NOT NULL CHECK (estado IN ('cargado','pregunta','rechazado','error','ignorado')),
    respuesta   TEXT,                          -- lo que contesta el bot
    respondido  INTEGER NOT NULL DEFAULT 0,    -- 1 cuando el Worker confirmó que salió
    error       TEXT,
    costo_usd   REAL,
    recibido_en TEXT    NOT NULL,              -- cuándo lo mandó el chico (no cuándo lo leyó Hornera)
    creado_en   TEXT    NOT NULL
) STRICT;
CREATE INDEX ix_mensaje_whatsapp_contacto ON mensaje_whatsapp(contacto, creado_en);
```

`purgarAdjuntos` (`server/adjuntos.ts`) no tiene que borrar el adjunto de un mensaje en `error`, `pregunta` o `rechazado`.
Usar la condición de `6027c9d`, cambiando el nombre de la tabla.

**Verify**: `npm test` → pasa, incluido `schema.check.mjs`. El test de migración abre una base de la versión anterior y
encuentra las dos tablas.

### Step 3: El bot en Hornera (`server/whatsapp.ts`)

Partir de `git show 6027c9d:server/telegram.ts`.

**Se queda igual:**
- `interpretar` y `validar`: Haiku, salida `json_schema`, misma validación.
- `REGLAS` y `ESQUEMA`.
- `atender` y las respuestas ("Anotado: …", "Ese ya estaba anotado.", mes cerrado, error).
- `SEGUIR_PREGUNTA_MS`.
- `AYUDA`, con un cambio de texto. Antes decía "si no te contesto, no entró". Ahora dice: "si te contesto 'Recibido', queda
  en cola y lo anoto cuando la oficina se conecte".

**Cambia:**
- `clienteTelegram` pasa a ser `clienteWorker({ url, clave }, fetch)`, con `pendientes()`, `media(wamid)`,
  `responder(a, texto, respondeA)`, `hecho(wamids)` y `estado()`. Un 401 da "La clave del Worker no es válida".
- `procesarUpdate` pasa a ser `procesarMensaje(db, m, deps)`. El `origen` de cada gasto es `whatsapp:<wamid>:<n>`.
  La fecha de "hoy" para la IA es `recibido` (cuándo lo mandó), no la hora de proceso. Si no, un gasto del viernes leído el
  lunes caería en otro día y hasta en otro mes.
- `arrancarBot` hace el bucle cada 10 s: `pendientes()` y, por cada uno, en orden:
  1. Si el `wamid` **no** está en `mensaje_whatsapp`: procesar y registrar. Es una transacción con la carga, como en Telegram.
  2. Si está registrado con `respondido = 0` y tiene `respuesta`: `responder`, y `respondido = 1`.
  3. `hecho([wamid])`.

  Este orden hace que un corte en cualquier punto no cargue dos veces ni conteste dos veces. Errores:
  - de red, esperar 10 s y seguir;
  - un 401 frena el bot y deja el error para la pantalla.
- `reintentar` queda igual, con su guarda de "ya se está reintentando" (`6027c9d`, `server/app.ts`).
- Mensajes que no son texto ni imagen (audio, documento, ubicación): se registran como `ignorado`, con la respuesta
  "Por ahora solo leo texto y fotos". ponytail: sin audios ni PDF hasta que alguien los pida.

**Tests** (`server/whatsapp.test.ts`): partir de `server/telegram.test.ts` de `6027c9d`, con un Worker falso en memoria en
lugar de la API de Telegram. Mantener los 10 casos del plan 086 y sumar:
1. Corte después de registrar y antes de responder: al volver contesta una vez y marca hecho, sin cargar de nuevo.
2. Corte después de responder y antes de `hecho`: no contesta de nuevo.
3. Un mensaje del 30/11 leído el 2/12 va a noviembre si noviembre sigue abierto, o queda `rechazado` si está cerrado.
4. Un audio da `ignorado` con su respuesta.

**Verify**: `node --test server/whatsapp.test.ts` → todos pasan. `npm run typecheck` → exit 0.

### Step 4: Arranque, configuración y rutas

- **`electron/main.ts`:** `configWhatsapp()` guarda `{ url, clave }` en `whatsapp.key` con safeStorage. Partir de
  `tokenTelegram()` en `6027c9d`. Solo en rol servidor: si hay configuración, `arrancarBot`; guardarla o borrarla lo reinicia.
- **`server/app.ts`:** las rutas de `6027c9d` con `whatsapp` en lugar de `telegram`. `PUT /api/whatsapp/config` valida con
  `GET /estado` del Worker antes de guardar. Escrituras solo en la PC servidor. El cambio de configuración se audita sin la clave.
- **Prueba real con el Worker de desarrollo:**
  1. `npx wrangler@4 deploy --env dev`, con los secretos del número de prueba de Meta.
  2. En la app de Meta: webhook a `https://…workers.dev/webhook`, suscripción al campo `messages`.
  3. Hornera con `--user-data-dir=<carpeta temporal>`: configurar el Worker.
  4. Escribirle al número de prueba desde un celular agregado como destinatario de prueba: aparece pendiente.
  5. Autorizarlo y mandar "pagué 5000 limpieza vidrios <depto>" con foto: contesta "Anotado", y el movimiento con el
     comprobante está en Movimientos.
  6. Cerrar Hornera y mandar otro: a los 10 min llega "Recibido…". Abrir Hornera: lo anota y contesta.

**Verify**: `npm test` → pasa. La prueba real de arriba sale entera.

### Step 5: Pantalla "Gastos por WhatsApp"

Partir de `git show 6027c9d:src/Telegram.tsx`, en `src/WhatsApp.tsx` con la sección en `src/App.tsx` (Herramientas). Usar la
skill `modales` para la ventana de configuración.

- **Ventana de configuración:** campos URL y clave del Worker, y un texto corto que remite al manual para lo de Meta y
  Cloudflare.
- **Tarjeta del bot:** muestra el número (de `/estado`) y cuántos mensajes esperan en el Worker. Esto avisa si la PC estuvo
  apagada.
- **Contactos:** muestran el número, no solo el nombre de perfil, porque los nombres de WhatsApp se repiten o están vacíos.
- Lo demás queda igual que en `6027c9d`, que ya incluye el mes en hora local y el botón "Reintentar" ocupado.

**Verify**: `npm run typecheck` y `npm test` (incluye `src/estilos.test.ts`) → pasan. A mano: el recorrido del paso 4 desde la pantalla.

### Step 6: Manual, guía y decisiones

- `manual/manual.html`: partir de la sección de `356f652` y cambiar Telegram por WhatsApp, con el paso 0 resumido para quien
  lo arme.
- `manual/seed.ts`: contactos con números ficticios del tipo `549341000000x`.
- `GUIA-PRUEBAS.md`: el recorrido del paso 4, más estos casos:
  - Hornera cerrada: llega "Recibido" y al abrir entra.
  - Foto grande.
  - Audio.
- `DECISIONES.md`: WhatsApp en lugar de Telegram, por qué el Worker, y que hay un número para el bot y otro para Stays.
- Capturas y PDF: al final de la tanda (memoria "capturas al final").

**Verify**: `npm test` → pasa.

## Avisos al usuario (van al manual)

- Si el bot contesta "Recibido", el gasto está en cola y se anota cuando la PC servidor se conecte. **No** volver a mandarlo.
- Si no contesta nada en 15 min, avisar a la oficina: el Worker o Meta tienen un problema.
- "Deshacer" por WhatsApp no existe: se anula en la app (Movimientos o Gastos personales).

## STOP conditions

- El paso 0 no está hecho al llegar al paso 4. Los pasos 1 a 3 se pueden hacer igual.
- Meta cobra cada respuesta del bot sin cupo gratis (paso 0.4): avisar el costo estimado antes de seguir.
- La API de D1 o la de Graph que se encuentre al escribir el código no coincide con lo descrito: confirmar en la
  documentación oficial antes de adaptar.
- Hace falta una dependencia nueva en `package.json`. No debería: el Worker usa `fetch` y `crypto.subtle`, y wrangler va por `npx`.

## Fuera de alcance

- WhatsApp a los huéspedes: lo hace Stays, con AutochatBnB, Guest2n o su central de mensajes.
- Audios (transcribir), PDF como comprobante, anular por WhatsApp, consultas al asistente por WhatsApp.
- Plantillas de Meta (mensajes que inicia el bot fuera de la ventana de 24 h). El bot solo contesta.
- Dejar de usar el importador de Excel de gastos: queda hasta que el bot reemplace del todo al de WhatsApp actual.
