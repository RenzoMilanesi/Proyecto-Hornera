# Plan 093: Tope del monotributo por emisor — barra de lo facturado en el año y aviso al facturar

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result
> before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise. When done,
> update the status row for this plan in `plans/README.md`. Commit + push al cerrar cada paso (skill `commit-version`).
>
> **Drift check (run first)**: `git diff --stat f952b4a..HEAD -- schema.sql server/db.ts server/emisores.ts server/resumen.ts src/Emisores.tsx src/ResumenHornera.tsx src/Transferencias.tsx`
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW (solo muestra y avisa; no cambia cómo se emite)
- **Depends on**: 031, 036, 082 (hechos)
- **Category**: feature
- **Planned at**: commit `f952b4a` (v0.72.4), 2026-12-17

## Why this matters

Lautaro y Amancay son monotributistas: si lo facturado pasa el tope de su categoría, ARCA los recategoriza o los excluye.
Hoy la app solo muestra lo facturado en el mes y en 12 meses (Resumen Hornera); no sabe el tope ni avisa. Las
decisiones salen del grill-me del 2026-12-17 (`DECISIONES.md`, "Tope del monotributo").

## Decisiones (no reabrir)

- Un **tope por emisor** (`emisor.tope`, centavos, NULL = sin tope: no hay barra). Se edita a mano en la ficha del emisor.
- Lo facturado se cuenta **por año calendario** (01/01 a hoy), igual que el panel del portal de Monotributo. Con la
  misma fuente que ya usa Resumen Hornera: comprobantes `aprobado` de `produccion` + `comprobante_arca` que no son de
  la app; las NC (3, 8, 13) restan. El año es el de **hoy**, no el del mes elegido.
- Barra: normal por debajo del **80 %** (fijo), amarilla desde el 80 % y roja al pasar el tope.
- Se ve en Resumen Hornera (barra + lo del mes elegido; sale la columna "Últimos 12 meses"), en Emisores (columna) y al
  facturar: un pago (con el importe sumado) y en lote (con todo lo marcado sumado, por emisor).
- **Solo avisa.** Nunca impide emitir. Una factura de homologación no suma.
- Fuera: tabla de categorías, sugerir otro emisor, proyección, bloqueo, aviso de Mis Comprobantes sin importar.

## Current state

- `schema.sql:641` `CREATE TABLE emisor (... activo INTEGER ...) STRICT;` — sin tope. Esquema 32 (`MIGRACIONES` en
  `server/db.ts` termina en `// 31 → 32`).
- `server/resumen.ts:123-130` `SQL_FACTURADO` (emitido en producción ∪ Mis Comprobantes no de la app, NC restan) y
  `:156-160` la consulta `facturado` → `{ emisor, mes, doce }[]`, solo emisores con facturas en los 12 meses.
- `server/emisores.ts:45` `listarEmisores(db, claves)` → filas de `emisor` sin `cert_pem` + `certificado` + `tiene_clave`.
  `validarEmisor` arma el objeto que se guarda (`crearEmisor`/`editarEmisor` usan parámetros con nombre).
- `src/ResumenHornera.tsx:152-163` tarjeta "Facturado por emisor" (tabla Emisor / En mes / Últimos 12 meses).
- `src/Transferencias.tsx:118` `EmisorLista` (lo que usan `FormFactura` y `FormLoteFacturas` de `GET /api/emisores`).
- Tests: `server/resumen.test.ts:125` espera `{ emisor: 'Emisor Uno', mes: 80000, doce: 100000 }`.

## Steps

### Paso 1 — Servidor: `emisor.tope` y lo facturado en el año

1. `schema.sql`, en `emisor` después de `activo`: `tope INTEGER CHECK (tope IS NULL OR tope > 0)  -- centavos; el de la categoría del monotributo`.
2. `server/db.ts`: migración `// 32 → 33: tope del monotributo por emisor (plan 093).`
   `ALTER TABLE emisor ADD COLUMN tope INTEGER CHECK (tope IS NULL OR tope > 0);`
3. `schema.check.mjs`, junto a los checks de emisor: `tope = 0` falla con CHECK; `tope = 4515165941` pasa; NULL pasa.
4. Mover `SQL_FACTURADO` de `server/resumen.ts` a `server/emisores.ts` (exportado; importa `SQL_DE_HORNERA` de
   `misComprobantes.ts`, que no importa `emisores.ts`). Agregar en `emisores.ts`:
   `facturadoDelAnio(db, anio)` → `Map<emisor_id, centavos>` (`substr(fecha, 1, 4) = anio`).
5. `listarEmisores(db, claves, hoy = hoyLocal())` agrega `facturado_anio` a cada emisor (0 si no tiene). También la
   llama `server/avisos.ts` (certificados por vencer): una consulta más por aviso, sin costo que importe.
6. `validarEmisor`: `tope` = `null` si viene vacío; si no, entero > 0 (centavos) o tira "El tope es un importe mayor que 0.".
   Agregar `tope = :tope` al `INSERT` y al `UPDATE`.
7. `resumenHornera`: la consulta `facturado` pasa a ser por emisor (`FROM emisor e LEFT JOIN (SQL_FACTURADO) f`),
   devuelve `{ emisor, tope, mes, anio }` con `anio` = año de `hoy`, y lista los emisores activos de producción más los
   que tengan algo en el mes o el año (uno de homologación factura de prueba: no tiene barra que mirar). `hoy` por
   defecto `hoyLocal()`.
8. Tests:
   - `server/resumen.test.ts:125` → `{ emisor: 'Emisor Uno', tope: null, mes: 80000, anio: 100000 }` (la de 2025 no suma).
     Agregar un emisor inactivo sin facturas y uno activo de homologación sin facturas: no aparecen.
   - `server/emisores.test.ts`: alta con `tope: 4515165941` lo guarda y `GET /api/emisores` devuelve `tope` y
     `facturado_anio`; `tope: 0` y `tope: -1` y `tope: 'x'` → 400; `tope: null` borra el tope.
   - `facturadoDelAnio`: una factura y su NC de producción, una de homologación (no suma), una del año anterior (no suma).

**Verify**: `npm run typecheck` y `npm test` en verde.

### Paso 2 — Interfaz: barra en Emisores y Resumen Hornera

1. `src/api.ts`: `nivelTope(facturado, tope)` → `null` sin tope; `'pasa'` si `facturado > tope`; `'cerca'` desde el 80 %;
   si no, `'ok'`. Test en `src/api.test.ts` (sin tope, 79,9 %, 80 %, justo el tope, un centavo más).
2. `src/Emisores.tsx`: exportar `BarraTope({ facturado, tope })`: `Progress` de antd con el % (tope en 100), color
   `token.colorWarning` en `'cerca'`, `status="exception"` en `'pasa'`; debajo "$ facturado de $ tope" y, si pasa,
   "se pasó por $ X". Sin tope: "Sin tope cargado" en secundario.
3. Ficha del emisor (`FormEmisor`): campo "Tope anual del monotributo" con `entradaPlata` (pesos; se manda en centavos,
   vacío = null), en una sección "Tope del monotributo" con la explicación: el de su categoría, se cambia cuando ARCA
   actualiza los valores; la barra cuenta desde el 01/01 como el portal.
4. Tabla de Emisores: columna "Facturado en {año}" con `BarraTope` (solo emisores de producción; homologación: "—").
5. `src/ResumenHornera.tsx`: la tarjeta pasa a "Facturado por emisor": columnas Emisor / `En {mes}` / `En {año} (al {hoy})`
   con `BarraTope`. Texto: "Del 01/01 a hoy, como el panel del portal de Monotributo. La barra se pone amarilla desde el
   80 % del tope y roja al pasarlo." Sacar la columna de 12 meses y el texto viejo.

**Verify**: `npm run typecheck` y `npm test`. A mano (`npx electron . --user-data-dir=<carpeta temporal>`): cargar un tope,
ver la barra en Emisores y en Resumen Hornera.

### Paso 3 — Aviso al facturar (uno y en lote)

Skill `modales` para los dos modales.

1. `EmisorLista` suma `tope: number | null; facturado_anio: number`.
2. `FormFactura`: con un emisor de producción con tope elegido, una fila en la ficha "Tope {año}" con `BarraTope`
   de `facturado_anio + importe`. Si queda `'cerca'` o `'pasa'`, el `help` del Emisor lo dice en warning
   ("Con esta factura {emisor} llega al X % del tope" / "pasa el tope"). No deshabilita Emitir.
3. `FormLoteFacturas`: debajo de la tabla, por cada emisor de producción con tope usado en filas marcadas o ya emitidas
   en esta ventana: "Con el lote, {emisor}" + `BarraTope` de `facturado_anio + suma de esas filas`. Las filas ya
   emitidas siguen contando (el `facturado_anio` es de cuando se abrió la ventana).
4. Manual (`manual/manual.html`): Resumen Hornera (línea de "Facturado por emisor"), capítulo 16 Emisores (tope y barra) y
   facturar (aviso). `GUIA-PRUEBAS.md`: un caso de prueba (cargar tope, ver barra amarilla con una factura que pasa el 80 %,
   roja al pasarlo, comparar con el portal). Capturas: no (memoria "capturas al final").

**Verify**: `npm run typecheck` y `npm test`; a mano en homologación: la barra no cambia (no suma); en un emisor de
producción con tope bajo, el aviso aparece y Emitir sigue habilitado.

## STOP conditions

- La migración falla sobre una base real copiada (CHECK de ALTER TABLE): parar e informar.
- `misComprobantes.ts` pasa a importar `emisores.ts` (ciclo): parar.

## Fuera de alcance

Lo descartado en el grill-me; avisos en la campanita; historial de topes por año.
