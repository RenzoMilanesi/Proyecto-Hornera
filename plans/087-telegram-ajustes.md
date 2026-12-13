# Plan 087: Ajustes del bot de Telegram (revisión del plan 086)

> **Executor instructions**: Seguir los pasos en orden, correr cada verificación. Si algo de "STOP conditions" pasa, parar
> y avisar. Un solo commit al final (skill `commit-version`, patch). Actualizar la fila en `plans/README.md`.
>
> **Drift check (run first)**: `git log --oneline -3 -- src/Telegram.tsx server/adjuntos.ts server/telegram.ts`
> Escrito sobre v0.68.0 (`356f652`). Si `src/Telegram.tsx` ya no tiene `mesActual` o `purgarAdjuntos` ya no excluye
> `estado IN ('error', 'pregunta')`, STOP.

## Status

- **Priority**: P3
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 086
- **Category**: correctness
- **Planned at**: v0.68.0 (`356f652`), 2026-12-13

## Por qué

Revisión del código del plan 086. Tres detalles chicos, ninguno pierde plata:

1. **Mes de la pantalla en UTC.** `src/Telegram.tsx:20`:
   ```ts
   const mesActual = () => new Date().toISOString().slice(0, 7);
   ```
   El 31 a partir de las 21 h (Rosario es UTC−3) da el mes siguiente: la pantalla abre vacía. CLAUDE.md pide las fechas
   con `hoy` de `src/api.ts` (`export const hoy = () => new Date().toLocaleDateString('sv-SE');`, fecha local).
2. **"Reintentar" dos veces.** `src/Telegram.tsx:113` no deshabilita el botón mientras espera a la IA (unos segundos).
   Un doble clic llama dos veces a `reintentar` (`server/telegram.ts:234`): el segundo ve todavía `estado = 'error'`,
   `cargarGasto` lo da por `repetido` (no duplica plata) pero le pisa la respuesta a "Ese ya estaba anotado" y **le
   manda un segundo mensaje al chico**.
3. **La foto de un mensaje rechazado se borra a los 30 días.** `server/adjuntos.ts:49-53` protege la foto solo en
   `error` y `pregunta`. Un `rechazado` (mes cerrado, código que no cierra) es justo el que la oficina carga a mano
   después, y necesita la foto.

## Pasos

1. `src/Telegram.tsx`: importar `hoy` de `./api.ts` y cambiar `mesActual` por `() => hoy().slice(0, 7)`.
   `ultimosMeses` está bien (pone el día 1 en hora local): no tocar.
2. `src/Telegram.tsx`: el botón Reintentar con `loading` mientras corre. Patrón del repo: `useUnaVez` de `src/api.ts`
   (ver `FormBot` en el mismo archivo). Lo mínimo: un `useState<number | null>` con el id en curso, `loading={enCurso === m.id}`
   y `disabled={enCurso !== null}`.
   Además, en el servidor (`server/app.ts`, ruta `POST /api/telegram/mensajes/:id/reintentar`): un `Set<number>` de ids
   en curso; si el id ya está, responder 400 `'Ese mensaje ya se está reintentando.'`; sacarlo en `finally`.
3. `server/adjuntos.ts:51`: `estado IN ('error', 'pregunta', 'rechazado')`. Actualizar el comentario de
   `mensaje_telegram` en `schema.sql` si menciona qué fotos se conservan (no cambia el esquema: sin migración).
4. Tests:
   - `server/movimientos.test.ts`, test "la foto de un mensaje de Telegram sin cargar no se purga…": agregar un mensaje
     `rechazado` y comprobar que su foto queda.
   - `server/telegram.test.ts`, test de la API: dos `POST …/reintentar` simultáneos (`Promise.all`) con una IA falsa lenta →
     uno 200 y otro 400, y `tg.enviados` con una sola respuesta.

## Verificación

- `npm run typecheck` sin errores.
- `npm test`: todos pasan, `schema OK`.
- A mano (opcional): base de demo (`node manual/seed.ts <carpeta>`), pantalla *Gastos por Telegram*: el mes elegido es
  el de hoy en hora local.

## Fuera de alcance

- Cambiar cómo se junta la respuesta a una pregunta con el mensaje anterior (`SEGUIR_PREGUNTA_MS`): ver "Considerado".
- Álbumes de fotos (varias fotos en un mensaje llegan como mensajes separados): esperar a ver si pasa en la práctica.

## STOP conditions

- Si `reintentar` ya tiene alguna protección de concurrencia, no duplicarla: solo el botón.
- Si un test de purga existente espera que se borre la foto de un `rechazado`, parar y preguntar.

## Considerado y descartado

- **Juntar con la pregunta anterior un mensaje que no tiene nada que ver** (dentro de 30 min): la IA podría mezclar dos
  gastos. Riesgo bajo (el bot contesta qué anotó y se corrige en Movimientos); medir antes de cambiar.
- **`procesarUpdate` que tira antes de registrar** avanza el offset sin fila: el chico no recibe "Anotado", que es la regla
  pactada. Aceptable.
- **El token en mensajes de error de `fetch`**: Node no incluye la URL en "fetch failed"; no se filtra.
