# Plan 090: La marca "va a Costos" queda guardada en cada gasto y los meses cerrados no cambian al marcar un concepto

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 28bb46e..HEAD -- schema.sql server/db.ts schema.check.mjs server/movimientos.ts server/liquidacion/servicio.ts server/liquidacion/hoja.ts server/app.test.ts server/liquidacion/servicio.test.ts src/Liquidacion.tsx`
> The feature this plan fixes was written on top of `28bb46e` (sin commitear en ese momento, luego commiteado como v0.71.0).
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED (dinero: hoja del propietario de meses cerrados)
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `28bb46e` + diff de v0.71.0, 2026-12-14

## Why this matters

Desde v0.71.0 un concepto marcado `concepto.es_costo = 1` (p. ej. "Comisión Booking") hace que sus gastos de depto se
resten en Costos (antes de honorarios). En el mes abierto anda. Pero `hojaDepto` (PDF del propietario) y el detalle de
Liquidación separan los gastos con la marca **de hoy** también en los meses **cerrados**, mientras la liquidación guardada
(`liquidacion.comisiones_*`, `liquidacion.movimientos_*`) se calculó con la marca de ese momento. Caso real inmediato: en
noviembre (cerrado) la "Comisión Booking" fue Gastos Varios; al marcar el concepto hoy, el PDF de noviembre muestra
"Comisiones OTAs/agentes/CM" en **positivo** (+$ 23.088), saca el gasto de Gastos Varios y el cuadro "Valor liquidación final"
deja de cerrar con el saldo guardado. Lo mismo al revés si se desmarca un concepto.

## Current state

- `server/liquidacion/hoja.ts` — arma el PDF. Hoy separa por la marca actual del concepto, para cualquier mes:
  ```ts
  const todos = db.prepare(`
    SELECT m.fecha, m.tipo, c.nombre AS concepto, m.detalle, m.importe_ars AS ars, m.importe_usd AS usd,
           (m.tipo = 'gasto' AND COALESCE(c.es_costo, 0) = 1) AS costo
    FROM movimiento m LEFT JOIN concepto c ON c.id = m.concepto_id ...
  // ponytail: en un mes cerrado se separan con la marca de hoy del concepto; ...
  ```
  y al final `comisiones: gastosCosto.reduce(..., comisiones)` (resta de las comisiones guardadas los gastos-costo).
- `server/liquidacion/servicio.ts` (`liquidarPeriodo`, solo meses abiertos) — `movimientosDe` con la misma expresión `costo`.
- `server/movimientos.ts` — `marcarConceptoCosto(db, { nombre, es_costo })` hace `UPDATE concepto SET es_costo`; `listarMovimientos`
  devuelve `COALESCE(c.es_costo, 0) AS es_costo` (lo usa `src/Liquidacion.tsx` para la etiqueta "En Costos", el botón
  "Pasar a Costos / a Gastos Varios" y para separar las comisiones OTA/CM en el texto de "− Costos").
- `schema.sql` — triggers `tr_mov_periodo_cerrado_ins/_upd/_del`: un movimiento de un período cerrado (salvo tipo
  `liquidacion`) no se puede insertar, modificar ni borrar. Eso es lo que congela los meses cerrados.
- Reglas del repo (CLAUDE.md): cambio de esquema = `schema.sql` + migración nueva al final de `MIGRACIONES` en `server/db.ts`
  + `schema.check.mjs`, juntos. Los tests de migración de `server/app.test.ts` (“una base del esquema 1 migrada…”,
  “…conserva sus datos…”, “migración 21 → 22…”) arman bases viejas quitando con `.replace` lo agregado por cada migración:
  hay que agregar la línea nueva igual que se hizo con `es_costo` de `concepto`.

## Commands you will need

| Purpose   | Command                 | Expected on success |
|-----------|-------------------------|---------------------|
| Typecheck | `npm run typecheck`     | exit 0              |
| Tests     | `npm test`              | 0 fail              |
| Un test   | `node --test server/liquidacion/servicio.test.ts` | 0 fail |

## Scope

**In scope**: `schema.sql`, `server/db.ts`, `schema.check.mjs`, `server/movimientos.ts`, `server/liquidacion/servicio.ts`,
`server/liquidacion/hoja.ts`, `server/app.test.ts`, `server/liquidacion/servicio.test.ts`.

**Out of scope**: `server/liquidacion/motor.ts` (no cambia), `cierre.ts` (ya guarda `comisiones` con los gastos-costo),
`src/` (sigue leyendo `es_costo` de `listarMovimientos`, que ahora será el del movimiento).

## Git workflow

Skill `commit-version` (patch: es un fix). Mensaje `Fix: ... (v0.71.x)` como en `git log`.

## Steps

### Step 1: Columna `movimiento.es_costo` que copia la marca del concepto

- `schema.sql`, tabla `movimiento`: `es_costo INTEGER NOT NULL DEFAULT 0 CHECK (es_costo IN (0,1)), -- copia de concepto.es_costo al cargar; congela los meses cerrados`.
- Dos triggers nuevos (después de `tr_mov_periodo_cerrado_*`):
  ```sql
  CREATE TRIGGER tr_mov_es_costo_ins AFTER INSERT ON movimiento BEGIN
      UPDATE movimiento SET es_costo = COALESCE((SELECT es_costo FROM concepto WHERE id = NEW.concepto_id), 0) WHERE id = NEW.id;
  END;
  CREATE TRIGGER tr_mov_es_costo_upd AFTER UPDATE OF concepto_id ON movimiento BEGIN
      UPDATE movimiento SET es_costo = COALESCE((SELECT es_costo FROM concepto WHERE id = NEW.concepto_id), 0) WHERE id = NEW.id;
  END;
  ```
  (Un pago `liquidacion` post-cierre pasa el trigger de cerrado: su `UPDATE` también, porque el trigger de cerrado lo excluye.)
- Migración nueva al final de `MIGRACIONES`: `ALTER TABLE movimiento ADD COLUMN ...` + los dos triggers +
  `UPDATE movimiento SET es_costo = 1 WHERE concepto_id IN (SELECT id FROM concepto WHERE es_costo = 1) AND periodo_id IN (SELECT id FROM periodo WHERE estado = 'abierto');`
  — hay que desactivar el chequeo de cerrados no hace falta: solo toca abiertos.
- `schema.check.mjs`: un gasto con concepto `es_costo = 1` queda con `movimiento.es_costo = 1`; `UPDATE movimiento SET es_costo = 2` falla con `CHECK`.

**Verify**: `node schema.check.mjs` → sin salida, exit 0.

### Step 2: Marcar un concepto actualiza solo los gastos de meses abiertos

En `marcarConceptoCosto`, después del `UPDATE concepto`:
`UPDATE movimiento SET es_costo = ? WHERE concepto_id = ? AND periodo_id IN (SELECT id FROM periodo WHERE estado = 'abierto')`.
En `listarMovimientos`, cambiar `COALESCE(c.es_costo, 0) AS es_costo` por `m.es_costo`.

**Verify**: `npm run typecheck` → exit 0.

### Step 3: Liquidación y hoja leen la marca del movimiento

- `servicio.ts` `movimientosDe` y `hoja.ts` `todos`: `(m.tipo = 'gasto' AND m.es_costo = 1) AS costo` (sacar el `LEFT JOIN concepto` de
  `servicio.ts` si queda sin uso; `hoja.ts` lo sigue necesitando para el nombre).
- Borrar el comentario `ponytail:` de `hoja.ts` sobre meses cerrados: ya no aplica.

**Verify**: `node --test server/liquidacion/servicio.test.ts` → 0 fail.

### Step 4: Tests de migración

En `server/app.test.ts`, en los dos `.replace` de esquema viejo (test “una base del esquema 1 migrada…” y “migración 21 → 22…”)
quitar también la línea `es_costo` de `movimiento` y los triggers `tr_mov_es_costo_*`
(`.replace(/CREATE TRIGGER tr_mov_es_costo_[\s\S]*?END;/g, '')`). En “…conserva sus datos…”, la tabla mínima `movimiento`
necesita `concepto_id INTEGER, periodo_id INTEGER` si la migración la lee.

**Verify**: `node --test server/app.test.ts` → 0 fail.

## Test plan

En `server/liquidacion/servicio.test.ts`, test nuevo modelado sobre “un gasto de concepto marcado como costo va a Costos…”:
1. Mes `2026-04` cerrado con una fila en `liquidacion` (`comisiones_ars = 0`, `movimientos_ars = -2000000`) y un gasto
   "Comisión Booking" de −20.000 cargado **antes** de cerrar; mes `2026-05` abierto con otro gasto igual.
2. `marcarConceptoCosto(db, { nombre: 'Comisión Booking', es_costo: true })`.
3. `hojaDepto(db, '2026-04', 'AAA')`: `detalle.gastosCosto` vacío, `detalle.movimientos` incluye la comisión,
   `detalle.comisiones` = `{ ars: 0, ... }` (no positiva), `resumen.excepcionales === -2000000`.
4. `liquidarPeriodo(db, '2026-05')`: la comisión de mayo sí va a `comisiones`.
5. Un gasto nuevo de mayo con ese concepto, cargado con `crearMovimiento`, nace con `es_costo = 1`; cambiarle el concepto a
   "EPE" con `editarMovimiento` lo deja en 0.

## Done criteria

- [ ] `npm run typecheck` exit 0
- [ ] `npm test` 0 fail, con el test nuevo
- [ ] `grep -n "c.es_costo" server/liquidacion/hoja.ts server/liquidacion/servicio.ts server/movimientos.ts` → sin resultados salvo el `SELECT ... FROM concepto` de `marcarConceptoCosto`
- [ ] `plans/README.md` actualizado

## STOP conditions

- El `UPDATE` del trigger AFTER INSERT dispara `tr_mov_periodo_cerrado_upd` en algún camino real (p. ej. importador sobre un mes cerrado): reportar en vez de tocar ese trigger.
- La migración necesita cambiar filas de un período cerrado.
- Algún test existente de cierre o regresión cambia de valores.

## Maintenance notes

- Toda carga nueva de movimientos pasa por los triggers: no hace falta tocar `crearMovimiento`, importadores, WhatsApp ni tarjetas.
- Reabrir un mes (`reabrir`) no recalcula `movimiento.es_costo`: un mes reabierto conserva la marca que tenía. Si se quiere que tome la del concepto de hoy, alcanza con volver a apretar "Pasar a Costos".
