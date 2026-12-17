# Plan 091: Comprobantes de transferencias en los pagos y adelantos, y en el mail al propietario

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MED (migración de `adjunto`; no toca plata)
- **Depends on**: none
- **Category**: feature
- **Planned at**: commit `0f07fc0` (v0.71.4), 2026-12-16

## Why this matters

La oficina quiere mandarle al propietario, junto con la liquidación y la factura, los comprobantes de las transferencias que
le hizo en el mes: el pago de fin de mes y los adelantos (pre-liquidación). Además el comprobante es la constancia del
movimiento. Hoy un movimiento tiene como mucho un comprobante, Transferencias no los muestra y los adelantos ni aparecen ahí.

## Decisiones (grill con el usuario, 2026-12-16)

1. Una transferencia puede cubrir varios deptos del mismo propietario, y un depto se puede pagar en varias: comprobante ↔
   movimiento es **N a N** (tabla `adjunto_movimiento`).
2. "Validación" = solo una marca visible (clip y aviso "sin comprobante"); no bloquea nada.
3. Se adjuntan al marcar pagado (opcional) y después, desde el pago ya hecho.
4. Para compartir: al adjuntar, se ofrecen los comprobantes ya subidos de ese propietario en ese mes, para tildarlos.
5. Viajan en el mismo mail mensual (liquidación + facturas + comprobantes); un comprobante compartido va una vez.
6. Lote de mails: aviso "N sin comprobante" (no bloquea); si se sumó un comprobante después del último envío, la fila vuelve a quedar marcada.
7. Vale para todos los movimientos: Movimientos también admite varios comprobantes. Los de hoy se migran.
8. En el mail se renombran: `Transferencia 1C 2B 10-05-2026.pdf` (deptos que cubre, fecha del movimiento); `Adelanto …` si solo cubre adelantos; repetidos se numeran.
9. Adelantos en Transferencias: se ven por depto, se les adjunta y **se cargan desde ahí**.
10. Transferencias lista también el mes abierto: ahí se cargan adelantos (todavía no hay saldo); en los cerrados solo se ven y se adjunta.

Supuestos propios: adjuntar a un movimiento de un mes cerrado no reabre nada (no cambia plata); un pago anulado conserva
sus comprobantes pero no se mandan; quitar un comprobante de un movimiento solo lo desliga (suelto, lo borra la purga de
30 días); si los adjuntos de un mail pasan el límite de Gmail, ese propietario da error y el lote sigue.

## Pasos

### Paso 1 — Comprobantes N a N (esquema, servidor, Movimientos)

- `schema.sql`: `adjunto` sin `movimiento_id`; tabla nueva `adjunto_movimiento(adjunto_id, movimiento_id, vinculado_en)`,
  PK compuesta, ambas FK `ON DELETE CASCADE`, índice por movimiento. Migración 31 → 32 en `server/db.ts`: copia los vínculos
  actuales y rehace `adjunto` (patrón de `depto_nueva`). `schema.check.mjs`: el vínculo duplicado falla. Tests de migración de
  `server/app.test.ts`: quitar también `adjunto_movimiento`.
- `server/adjuntos.ts`: `adjuntosDe(db, movId)` → `{ id, nombre }[]`; `ponerAdjuntos(db, movId, ids)` deja exactamente esos
  (conserva `vinculado_en` de los que ya estaban); la purga borra los que no tienen vínculo.
- `DatosMovimiento.adjuntos?: number[]` (reemplaza `adjunto_id`); `crearMovimiento`/`editarMovimiento`/`listarMovimientos`,
  asistente (`propuestas.ts`) y WhatsApp usan la lista. Ruta `PUT /api/movimientos/:id/adjuntos` (también en meses cerrados), auditada.
- `src/Adjuntos.tsx`: `ElegirAdjuntos` (lista con ver/quitar, subir varios, tildar los "ya subidos este mes"). Movimientos la usa.
- **Verificación**: `npm run typecheck`, `npm test`; test de migración con datos (el comprobante de un movimiento sigue ligado).

### Paso 2 — Comprobantes en los pagos de Transferencias

- `listarTransferencias`: cada pago trae `adjuntos`. `pagarLiquidacion` acepta `adjuntos`.
- `FormPago` con `ElegirAdjuntos` (los ya subidos del propietario en el mes). En la fila desplegada, columna Comprobantes
  (clip por archivo o "sin comprobante") y botón para adjuntar después (modal `FormAdjuntos` → `PUT …/adjuntos`).
- **Verificación**: test de `pagarLiquidacion` con adjuntos; probar en la app.

### Paso 3 — Adelantos y mes abierto en Transferencias

- `listarTransferencias`: cada depto trae `adelantos` (tipo `pre_liquidacion`, vigentes) con sus adjuntos.
- `adelantosDelMes(db, mes)` para el mes abierto: deptos activos (y los que tengan adelantos) con propietario, CBU, moneda y adelantos. Ruta `GET /api/transferencias/adelantos`.
- Selector de mes con el abierto; en él, tabla de adelantos con "Cargar adelanto" (`FormAdelanto` → `POST /api/movimientos`
  tipo `pre_liquidacion`) y anular. En los cerrados, los adelantos aparecen en la fila desplegada con sus comprobantes.
- **Verificación**: test de `adelantosDelMes`; probar en la app.

### Paso 4 — Comprobantes en el mail mensual

- `aEnviar`: por propietario, `comprobantes` (sin repetir, renombrados), `sinComprobante` y `nuevos` (vínculo posterior al último envío).
- `armarMensaje`: `{adjuntos}` nombra los comprobantes; error si los adjuntos pasan el límite. La ruta adjunta los archivos.
- `FormLoteMails`: tags de comprobantes, aviso "N sin comprobante", marcada si `!enviado || nuevos`.
- **Verificación**: tests en `server/mails.test.ts` (nombres, dedupe, nuevos, texto, límite).
