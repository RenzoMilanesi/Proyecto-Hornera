# Plan 092: Comprobantes — no perder uno destildado, adjuntar desde Movimientos en meses cerrados y tests de las rutas nuevas

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result
> before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise. When done,
> update the status row for this plan in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 95ceab7..HEAD -- server/adjuntos.ts server/movimientos.test.ts server/app.test.ts src/Movimientos.tsx src/Transferencias.tsx src/Adjuntos.tsx`
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 091 (hecho)
- **Category**: bug + gap + tests
- **Planned at**: commit `95ceab7` (v0.72.3), 2026-12-16

## Why this matters

Revisión `improve deep` del plan 091 (`0f07fc0..95ceab7`). Tres cosas chicas:

1. **Un comprobante destildado se puede borrar al día siguiente.** `purgarAdjuntos` (corre al arrancar la app, `server/app.ts:112`)
   borra los comprobantes sin vínculo cuyo `creado_en` tiene más de 30 días. Con el plan 091 destildar es normal ("Cambiar" en
   Transferencias, la lista de Movimientos): si alguien destilda por error un comprobante subido hace más de un mes y guarda, al
   próximo arranque desaparece sin vuelta atrás. La gracia de 30 días tiene que contar desde que quedó suelto, no desde la subida.
2. **Decisión 7 del plan 091 a medias:** "vale para todos los movimientos", pero en Movimientos solo se adjunta al editar, y editar
   está bloqueado en meses cerrados y para pagos/transferencias. Un gasto de un mes cerrado no puede recibir su comprobante desde
   ningún lado, aunque la ruta `PUT /api/movimientos/:id/adjuntos` ya lo permite.
3. Las dos rutas nuevas (`PUT /api/movimientos/:id/adjuntos`, `GET /api/transferencias/adelantos`) solo tienen tests de la función,
   no del cableado de la ruta (p. ej. leer `req.body.adjuntos`).

## Current state

- `server/adjuntos.ts`:
  ```ts
  export function ponerAdjuntos(db: DatabaseSync, movimientoId: number, ids: unknown) {
    ...
    db.prepare('DELETE FROM adjunto_movimiento WHERE movimiento_id = ? AND adjunto_id NOT IN (SELECT value FROM json_each(?))').run(movimientoId, lista);
    db.prepare(`INSERT OR IGNORE INTO adjunto_movimiento(adjunto_id, movimiento_id, vinculado_en)
      SELECT value, ?, ? FROM json_each(?)`).run(movimientoId, sello(), lista);
  }
  ...
  export function purgarAdjuntos(db: DatabaseSync, ahora = new Date()) {
    return Number(db.prepare(`DELETE FROM adjunto WHERE NOT EXISTS (SELECT 1 FROM adjunto_movimiento am WHERE am.adjunto_id = adjunto.id) AND creado_en < ?
      AND id NOT IN (SELECT adjunto_id FROM mensaje_whatsapp WHERE ...)`).run(sello(new Date(ahora.getTime() - 30 * 864e5))).changes);
  }
  ```
- `src/Transferencias.tsx`: `export interface AAdjuntar { id; tipo; codigo; propietario; fecha; importe; adjuntos }` y
  `export function FormAdjuntos({ m, delMes, alCerrar })` (modal que hace `PUT movimientos/:id/adjuntos`).
- `src/Movimientos.tsx`, columna de acciones (solo con el mes abierto y vigente: Editar / Anular):
  ```tsx
  render: (_: unknown, m) => m.estado !== 'vigente' ? <Tag>anulado</Tag> : abierto && (
    <Space size="small">
      {m.tipo !== 'liquidacion' && m.tipo !== 'transferencia' && <Button size="small" onClick={() => setForm({ editando: m })}>Editar</Button>}
      <Popconfirm ...><Button size="small" danger>Anular</Button></Popconfirm>
    </Space>
  ),
  ```
- Tests de rutas: `server/app.test.ts`, test "comprobantes por la API: subir, vincular al movimiento y bajarlo con su tipo (plan 068)"
  (usa `conApi(db, async (base) => …)` y `fetch`). Patrón a copiar.

## Commands

| Purpose | Command | Expected |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Tests | `npm test` | 0 fail, `schema OK` |
| Un archivo | `node --test server/movimientos.test.ts` | 0 fail |

## Steps

1. **Gracia desde que queda suelto.** En `ponerAdjuntos`, antes del `DELETE`, actualizar `creado_en = sello()` de los comprobantes
   que se quitan de este movimiento y no tienen vínculo con otro movimiento (comentario `ponytail:`: `creado_en` hace de "suelto
   desde" para la purga; sin columna nueva). No cambiar esquema.
   - Test en `server/movimientos.test.ts`: comprobante creado con `creado_en` de hace 40 días (UPDATE directo), vinculado y
     después quitado con `editarMovimiento(..., { adjuntos: [] })` → `purgarAdjuntos(db)` devuelve 0; con
     `new Date(Date.now() + 31 * 864e5)` devuelve 1. Uno que sigue vinculado a otro movimiento no cambia su `creado_en`.
   - Verificar: `node --test server/movimientos.test.ts` → 0 fail.
2. **Movimientos: "Comprobantes" en cualquier movimiento.** Mover `AAdjuntar` y `FormAdjuntos` de `src/Transferencias.tsx` a
   `src/Adjuntos.tsx` (Transferencias los importa de ahí). En la columna de acciones de `src/Movimientos.tsx`, para todo movimiento
   (vigente o anulado, mes abierto o cerrado) un `Button size="small" type="link"` "Comprobantes" que abre `FormAdjuntos` con
   `tipo` = `TIPOS[m.tipo]`, `codigo` = `m.depto ?? 'Empresa'`, `propietario` = `m.depto ?? 'Empresa'` (el rótulo de la ficha;
   cambiar el `dt` "Propietario" por "Depto" si queda raro), `importe` con `pesos`. Sin `delMes`. Al guardar, recargar la lista.
   Seguir la skill `modales` (`.claude/skills/modales/SKILL.md`).
   - Verificar: `npm run typecheck`; abrir la app con datos de demo (`node manual/seed.ts <carpeta>` y
     `npx electron . --user-data-dir=<carpeta>`), Movimientos de un mes cerrado → "Comprobantes" en un gasto → adjuntar → aparece el clip.
3. **Tests de las rutas.** En `server/app.test.ts`, junto al test del plan 068: `PUT /api/movimientos/:id/adjuntos` con
   `{ adjuntos: [id] }` → 200 y `GET /api/movimientos` lo lista; con `{ adjuntos: 'x' }` → 400 "lista de números"; con un id
   inexistente → 400. `GET /api/transferencias/adelantos?mes=` del mes abierto → 200 con los deptos; de un mes inexistente → 400.
   - Verificar: `npm test` → 0 fail.

## Out of scope

- No cambiar el límite de 18 MB del mail ni comprimir PDFs.
- No mostrar comprobantes en el Historial de Deptos/Propietarios.
- No tocar el asistente ni el bot de WhatsApp.

## STOP conditions

- Si `ponerAdjuntos` ya no tiene la forma del excerpt.
- Si mover `FormAdjuntos` crea un import circular entre `src/Adjuntos.tsx` y `src/Transferencias.tsx`.

## Maintenance

Cualquier otra pantalla que desvincule comprobantes tiene que pasar por `ponerAdjuntos` para heredar la gracia de 30 días.
