# Plan 095: Factura libre — facturar a un tercero o a un propietario por otra cosa que los honorarios de un pago

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result
> before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise. When done,
> update the status row for this plan in `plans/README.md`. Commit + push al cerrar cada paso (skill `commit-version`).
>
> **Drift check (run first)**: `git diff --stat a87c307..HEAD -- schema.sql schema.check.mjs server/db.ts server/facturacion.ts server/propietarios.ts server/auditoria.ts server/app.ts src/Comprobantes.tsx src/Transferencias.tsx src/Imprimir.tsx`
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MED (rehace la tabla `comprobante`, con facturas reales adentro; toca la emisión a ARCA)
- **Depends on**: 031, 033, 035, 093 (hechos)
- **Category**: feature
- **Planned at**: commit `a87c307` (v0.74.1), 2026-12-19

## Why this matters

Hoy Hornera solo factura los honorarios de un pago de liquidación (`POST /api/pagos/:id/factura`). Todo lo demás
(un servicio a una empresa, algo extra a un propietario) se hace en Comprobantes en Línea y se trae con Mis Comprobantes.
Las decisiones salen del grill-me del 2026-12-19 (`DECISIONES.md`, "Factura libre").

## Decisiones (no reabrir)

- **Receptor**: un selector con **Terceros** (nuevo) y **Propietarios** (toma sus datos fiscales de Propietarios).
  Siempre con CUIT o DNI: sin consumidor final anónimo (doc 99).
- **Terceros**: solo para facturar en esta tanda. Razón social, CUIT/DNI, condición frente al IVA, domicilio opcional.
  **Sin tipo** (cliente/proveedor). Carga a mano, con el validador de CUIT/CUIL (`validarCuit`). Alta y edición desde el
  mismo modal ("+ Nuevo tercero", editar el elegido); **sin pantalla Terceros**.
- **Detalle**: una línea, descripción + importe total. Solo **pesos**. La descripción va al PDF (a ARCA no viaja).
- **Concepto**: selector **Productos / Servicios**. Con Servicios, período desde/hasta (por defecto el mes de la fecha);
  con Productos no hay período.
- **Fecha**: hoy por defecto, editable dentro de lo que acepta ARCA (ver Paso 3, regla de fecha).
- **Suelta**: sin depto, mes ni movimiento. Aparece en Comprobantes, suma al tope del monotributo y al aviso del tope.
- **Dónde**: botón "Nueva factura" en Comprobantes. El PDF se descarga como hoy; sin mail.
- **Anulación**: botón "Nota de crédito" en la factura libre, NC **total** (mismo importe, receptor y período).
- **Rechazo de ARCA**: el error queda en el modal para corregir y reintentar. El intento rechazado se guarda (como hoy)
  pero **no** aparece como pendiente en Comprobantes ni en la campanita.

Decisiones técnicas (del plan, no del usuario):

- La factura libre vive en la **misma tabla `comprobante`**: numeración, tope (`SQL_FACTURADO`), dedupe con Mis Comprobantes
  (`SQL_DE_HORNERA`), lista, detalle y PDF siguen andando. Una factura es "libre" si `movimiento_id IS NULL`.
- Tabla `tercero` nueva, `UNIQUE (doc_tipo, doc_nro)`. Un tercero se edita, no se borra (las facturas guardan copia
  congelada del receptor en `receptor_json`).
- La fecha **no puede ser posterior a hoy**: una factura con fecha futura bloquea con 10016 las facturas de pagos de hoy
  del mismo punto de venta (ver comentario de `fechaArca` en `server/fiscal.ts`). Hacia atrás, 5 días (Productos) o 10
  (Servicios), y nunca antes del último autorizado: en ese caso **error**, no se sube la fecha en silencio (el usuario la eligió).

## Current state

- `schema.sql:664` `CREATE TABLE comprobante` con `periodo_id`, `depto_id`, `propietario_id`, `movimiento_id` **NOT NULL**;
  `serv_desde`/`serv_hasta` NOT NULL; sin `concepto` ni descripción. Índices en `:695-698`. Esquema 34 (`MIGRACIONES` en
  `server/db.ts` termina en `// 33 → 34`). Rehacer tabla: patrón de `adjunto_nueva` (`server/db.ts:507-519`, con
  `PRAGMA legacy_alter_table`); `abrirDb` ya migra con `foreign_keys = OFF`.
- `server/facturacion.ts`:
  - `emitirSinCandado` (`:170`) lee el pago con `leerPago` y llama `autorizar(db, e, keyPem, {...}, revisado, f)`.
  - `autorizar` (`:224`): `guardar` inserta todas las columnas; la regla 3 (intento sin respuesta) busca
    `WHERE c.movimiento_id = ? AND c.ambiente = ? AND c.cbte_tipo = ?` (`:266-269`); la fecha sale de
    `fechaComprobante({ fechaPago: c.fechaBase, fechaUltimo, hoy })`; el pedido va con `concepto: 2 as const` (`:283`).
  - `notaCreditoSinCandado` (`:201`) exige que el pago esté `anulado`.
  - `SQL_RECHAZO_PENDIENTE` (`:147`) y `listarComprobantes` (`:316`, `JOIN depto`, `JOIN movimiento`, `JOIN propietario`).
  - `detalleComprobante` (`:355`, `JOIN depto`) y `datosComprobante` (`:374`, `JOIN periodo`, `JOIN depto`;
    `detalle: 'Honorarios de administración — …'`).
- `server/arca.ts:223` `solicitarCAE` ya acepta `concepto?: 1 | 2 | 3`; con 1 no manda `FchServDesde/Hasta/FchVtoPago`.
- `server/propietarios.ts:68` `guardarDatosFiscales` valida doc tipo (80/96), CUIT (`validarCuit`), DNI 7-8 dígitos,
  condición (`CONDICIONES`) e inscripto/monotributista con DNI. `faltanDatosFiscales` en `facturacion.ts:72`.
- `server/avisos.ts:45` y `server/liquidacion/pagos.ts:92-100` hacen `JOIN movimiento`: una factura libre queda afuera sola.
- `server/auditoria.ts:127` nombra un comprobante por `d.codigo` (`JOIN depto`); `:47` etiquetas por tabla.
- `src/Comprobantes.tsx`: tabla (Depto, Propietario, ...), botones "Emitir nota de crédito" (`nc_pendiente`), "Reintentar",
  "PDF", "Ver detalle"; usa `FormFactura` y `FormNotaCredito` de `src/Transferencias.tsx` (`:136`, `:525`).
- `src/Imprimir.tsx:81` línea "Período facturado desde … hasta …"; `:91` la línea de detalle.

## Steps

### Paso 1 — Esquema: `tercero` y `comprobante` con factura libre

1. `schema.sql`, antes de `comprobante`:
   ```sql
   -- A quién se le hace una factura libre además de los propietarios (plan 095). Sin baja: las facturas copian el receptor.
   CREATE TABLE tercero (
       id             INTEGER PRIMARY KEY,
       razon_social   TEXT    NOT NULL CHECK (trim(razon_social) <> ''),
       doc_tipo       INTEGER NOT NULL CHECK (doc_tipo IN (80, 96)),       -- CUIT o DNI
       doc_nro        TEXT    NOT NULL,
       condicion_iva  TEXT    NOT NULL,                                     -- las de CONDICIONES (fiscal.ts)
       domicilio      TEXT,
       creado_en      TEXT    NOT NULL,
       CONSTRAINT uq_tercero_doc UNIQUE (doc_tipo, doc_nro)
   ) STRICT;
   ```
2. `comprobante` (rehecha):
   - `periodo_id`, `depto_id`, `propietario_id`, `movimiento_id` pasan a aceptar NULL.
   - `tercero_id INTEGER REFERENCES tercero(id)`, `concepto INTEGER NOT NULL DEFAULT 2 CHECK (concepto IN (1, 2))`,
     `descripcion TEXT`.
   - `serv_desde`/`serv_hasta` aceptan NULL; `CHECK ((concepto = 1) = (serv_desde IS NULL) AND (serv_desde IS NULL) = (serv_hasta IS NULL))`.
   - `CONSTRAINT ck_comprobante_origen CHECK (
        (movimiento_id IS NOT NULL AND periodo_id IS NOT NULL AND depto_id IS NOT NULL AND propietario_id IS NOT NULL
           AND tercero_id IS NULL AND descripcion IS NULL AND concepto = 2) OR
        (movimiento_id IS NULL AND periodo_id IS NULL AND depto_id IS NULL
           AND (propietario_id IS NULL) <> (tercero_id IS NULL) AND trim(descripcion) <> ''))`
   - Se mantienen los demás CHECK e índices (`ix_cbte_periodo_depto`, `ix_cbte_movimiento`, `ix_cbte_asociado`, `uq_cbte_numero`).
3. `server/db.ts`: migración `// 34 → 35: factura libre (plan 095): terceros y comprobantes sin pago.` con
   `CREATE TABLE tercero`, `CREATE TABLE comprobante_nueva (...)`, `INSERT INTO comprobante_nueva(<columnas de hoy>) SELECT <columnas de hoy> FROM comprobante`
   (concepto toma el DEFAULT 2), `DROP TABLE comprobante`, `PRAGMA legacy_alter_table = ON`, `ALTER TABLE comprobante_nueva RENAME TO comprobante`,
   `PRAGMA legacy_alter_table = OFF` y los cuatro índices. `asociado_id REFERENCES comprobante(id)` en `comprobante_nueva`
   (queda bien después del RENAME).
4. `schema.check.mjs`: con el helper `cbte(...)` de hoy siguen pasando los casos existentes. Agregar:
   - libre a un tercero (movimiento/periodo/depto/propietario NULL, `tercero_id` y `descripcion`) pasa;
   - libre con propietario y tercero a la vez → `ck_comprobante_origen`; libre sin ninguno → falla; libre sin descripción → falla;
   - de pago con `tercero_id` → falla; de pago con `concepto = 1` → falla;
   - `concepto = 1` con `serv_desde` → falla; `concepto = 2` sin `serv_desde` → falla;
   - `tercero` con el mismo `(doc_tipo, doc_nro)` dos veces → `uq_tercero_doc`; `doc_tipo = 99` → falla.
5. Test de migración (en `server/facturacion.test.ts` o donde estén los de migraciones): una base en esquema 34 con una
   factura y su NC migra a 35 con los mismos ids, `concepto = 2`, y `PRAGMA foreign_key_check` vacío.

**Verify**: `npm run typecheck` y `npm test` en verde.

### Paso 2 — Servidor: terceros

1. Extraer de `guardarDatosFiscales` (`server/propietarios.ts`) la validación a `validarFiscal(b, { completo })` exportada
   (mismos mensajes; `completo: true` exige razón social, doc y condición). `guardarDatosFiscales` la usa con `completo: false`.
2. `server/terceros.ts` (nuevo, corto):
   - `listarTerceros(db)` → `{ id, razon_social, doc_tipo, doc_nro, condicion_iva, domicilio }[]` por razón social.
   - `crearTercero(db, b)` / `editarTercero(db, id, b)`: `validarFiscal(b, { completo: true })`; doc repetido →
     "Ya hay un tercero con ese CUIT/DNI: {razón social}."; doc de un propietario (`fiscal_doc_nro`) →
     "Ese CUIT/DNI es de {propietario}: elegilo como propietario.". `auditar(db, 'tercero', …)`.
3. `server/auditoria.ts`: etiqueta `tercero: 'Tercero'`.
4. `server/app.ts`: `GET /api/terceros`, `POST /api/terceros`, `PUT /api/terceros/:id` (con `intentar`).
5. Tests (`server/terceros.test.ts`): alta válida; CUIT con dígito verificador mal → 400; DNI de 6 dígitos → 400;
   monotributista con DNI → 400; sin razón social → 400; doc repetido → 400 con el nombre; doc de un propietario → 400;
   editar cambia y audita; los tests de `propietarios.test.ts` siguen verdes.

**Verify**: `npm run typecheck` y `npm test`.

### Paso 3 — Servidor: emitir la factura libre y su NC

1. `server/facturacion.ts`, `emitirLibre(db, claves, cuerpo, f)` = `exclusivo(() => emitirLibreSinCandado(...))`. Cuerpo:
   `{ emisor_id, receptor: { tercero_id } | { propietario_id }, descripcion, importe, concepto: 1 | 2, fecha, serv_desde?, serv_hasta?, revisado? }`.
   Validaciones (todas antes de hablar con ARCA, con `Error` común, sin guardar nada):
   - emisor activo (`emisorConClave`, como hoy); importe entero > 0; descripción no vacía (recortada, hasta 200 caracteres);
   - receptor: un tercero existente, o un propietario con datos fiscales completos (mismo mensaje que `faltanDatosFiscales`);
   - **regla de fecha**: `fecha` ISO, `fecha <= hoy` y `fecha >= hoy − (concepto === 1 ? 5 : 10)` días
     ("ARCA acepta hasta N días antes de hoy y no fechas futuras.");
   - Servicios: `serv_desde <= serv_hasta`, ambos ISO. Productos: sin período.
2. `autorizar` recibe además `concepto`, `descripcion`, `tercero_id` y `fechaFija: boolean`:
   - `guardar` inserta las columnas nuevas; `periodo_id/depto_id/movimiento_id` pueden ir `null`.
   - Con `fechaFija`, si `fecha < fechaUltimo` tira `Error` ("ARCA ya tiene un comprobante del {dd/mm/aaaa} en ese punto de
     venta: la fecha no puede ser anterior.") **antes** de pedir el CAE; sin `fechaFija`, `fechaComprobante` como hoy.
   - Pedido: `concepto: c.concepto`; con 1, sin `servDesde/servHasta/vtoPago`.
   - Regla 3: la clave del intento anterior pasa a ser, según el comprobante: de pago → `movimiento_id` (como hoy);
     factura libre → `movimiento_id IS NULL AND asociado_id IS NULL AND emisor_id = ? AND punto_venta = ?`;
     NC de una libre → `asociado_id = <factura>`. El resto de la regla no cambia.
   - Auditoría: `{ libre: true, receptor: razón social, descripcion }` en vez de `{ pago, depto, mes }`.
3. `notaCreditoSinCandado`: si la factura tiene `movimiento_id`, exige pago anulado (como hoy); si es libre, no.
   Copia `concepto`, `descripcion`, `tercero_id`, `propietario_id` y el período (NULL en Productos).
4. `SQL_RECHAZO_PENDIENTE`: agregar `AND c.movimiento_id IS NOT NULL` (la NC de una libre también tiene `movimiento_id`
   NULL): un rechazo de una libre o de su NC no queda pendiente.
5. `listarComprobantes`: `LEFT JOIN` de `depto`, `movimiento` y `propietario`; devuelve además `libre: boolean` y
   `descripcion`; `codigo` NULL en las libres; `moneda` `'ARS'` si no hay propietario; `nc_pendiente` sigue siendo solo de
   pagos anulados, y suma `nc_disponible` = libre, factura vigente y no NC.
6. `detalleComprobante`: `LEFT JOIN depto`. `datosComprobante`: `LEFT JOIN periodo` y `depto`; `detalle` = `descripcion`
   si es libre (si no, el de hoy); `servDesde`/`servHasta` pueden ser NULL.
7. `server/auditoria.ts:127`: `COALESCE(d.codigo, json_extract(c.receptor_json, '$.razon_social'))` con `LEFT JOIN depto`.
8. `server/app.ts`: `POST /api/facturas/libre` con `conArca` (como la ruta del pago).
9. Tests (`server/facturacion.test.ts`, con el ARCA falso que ya usan):
   - libre a un tercero (Servicios) → aprobada, `concepto 2`, período en el pedido; a un propietario (Productos) → el XML
     del pedido no trae `FchServDesde`; suma en `facturadoDelAnio` y aparece en `listarComprobantes` con `libre: true`;
   - **inputs inválidos** → error sin fila en `comprobante`: importe 0, `'x'`, descripción vacía, tercero inexistente,
     propietario sin datos fiscales, fecha de mañana, fecha de hace 6 días en Productos (y 11 en Servicios),
     `serv_desde > serv_hasta`, emisor inactivo;
   - fecha anterior al último autorizado → error sin pedir el CAE (el ARCA falso no recibe `FECAESolicitar`);
   - rechazo de ARCA → fila `rechazado`, pero no sale en `listarComprobantes` ni en los avisos;
   - timeout (regla 3) en una libre → la siguiente libre del mismo emisor y punto de venta pide `revisado`; una factura
     de un pago **no** queda trabada por eso;
   - NC de una libre → aprobada con el mismo importe, `concepto` y receptor; después `nc_disponible` es false;
   - los tests de facturas de pagos siguen verdes sin cambios.

**Verify**: `npm run typecheck` y `npm test`.

### Paso 4 — Interfaz: "Nueva factura" en Comprobantes

Skill `modales` (ficha, secciones, plata con `entradaPlata`, error al pie).

1. `src/Comprobantes.tsx`: botón "Nueva factura" en la barra de arriba (vista "Desde Hornera"). Columna "Depto" muestra "—"
   en las libres; "Propietario" pasa a "Receptor"; en las libres, la descripción en secundario debajo (o tooltip).
   Botón "Nota de crédito" cuando `nc_disponible` (abre `FormNotaCredito` como hoy, con `codigo` = razón social).
   "Reintentar" no aparece en libres (no llegan rechazadas).
2. `FormFacturaLibre` (en `src/Comprobantes.tsx` si es corto; si no, archivo propio):
   - **Receptor**: `Select` con búsqueda, dos grupos ("Terceros", "Propietarios"), etiqueta "Razón social · CUIT".
     Debajo, "+ Nuevo tercero" y "Editar" (si el elegido es tercero) abren un modal chico con razón social, tipo y número de
     documento (validación de CUIT en vivo con la misma regla que `validarCuit`; mover la función a un lugar importable
     desde `src/` si hace falta), condición frente al IVA y domicilio. Al guardar, queda elegido.
     Un propietario sin datos fiscales aparece deshabilitado con "faltan datos fiscales".
   - **Comprobante**: emisor (como `FormFactura`, con `BarraTope` de `facturado_anio + importe`), concepto
     (`Segmented` Productos/Servicios), fecha (`Input type="date"`, `max` = hoy, `min` = hoy − 5/10), período desde/hasta
     solo con Servicios (por defecto el mes de la fecha).
   - **Detalle**: descripción (`Input`, 200 caracteres) e importe (`entradaPlata`).
   - Emitir: `POST /api/facturas/libre`. Error de ARCA o de validación → `Alert` al pie, el modal queda abierto con todo
     cargado. `ErrorRevisar` → mismo manejo que `FormFactura` (confirmar y reintentar con `revisado: true`).
     Aprobada → cierra y recarga.
3. `src/Imprimir.tsx`: la línea de período solo si `c.servDesde`; el detalle ya viene armado del servidor.
4. Manual (`manual/manual.html`, capítulo de Comprobantes): "Nueva factura" y la NC de una factura libre.
   `GUIA-PRUEBAS.md`: un caso en homologación (tercero nuevo, Servicios; propietario, Productos; fecha de mañana rechazada;
   NC; ver el PDF). Capturas: no (memoria "capturas al final").

**Verify**: `npm run typecheck` y `npm test`. A mano (`npx electron . --user-data-dir=<carpeta temporal>`) con un emisor de
homologación: emitir una libre a un tercero nuevo y otra a un propietario, ver el PDF, emitir la NC.

## STOP conditions

- La migración 34 → 35 falla sobre una copia de la base real, o `PRAGMA foreign_key_check` no da vacío: parar e informar.
- Algún uso de `comprobante` fuera de los listados en "Current state" se rompe con columnas NULL (grep
  `FROM comprobante\|JOIN comprobante` en `server/`): parar y listarlo antes de seguir.
- ARCA (homologación) rechaza el concepto 1 con el pedido armado así: parar con el código de error.

## Fuera de alcance

Pantalla de Terceros, baja de terceros, tipo de tercero, gastos o cuenta corriente por tercero, varias líneas, dólares,
consumidor final anónimo, NC parcial, mail de la factura libre, vincular la libre a un depto o movimiento, rechazos
pendientes de libres. **Padrón**: `padronDePropietario` (`server/propietarios.ts`) ya consulta la constancia de un CUIT con
el primer emisor de producción; se decidió carga a mano, pero sumarlo al alta del tercero es reutilizarlo si se pide.
