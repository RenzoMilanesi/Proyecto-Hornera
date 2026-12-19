# Plan 096: el error de red de una factura libre no habla de un pago ni de Transferencias

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result
> before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise. When done,
> update the status row for this plan in `plans/README.md`. Commit con la skill `commit-version` (patch).
>
> **Drift check (run first)**: `git diff --stat 391fcdc..HEAD -- server/facturacion.ts server/arca.ts server/facturacion.test.ts src/FacturaLibre.tsx`
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 095 (hecho)
- **Category**: bug (mensaje engañoso) + UX
- **Planned at**: commit `391fcdc` (v0.75.3), 2026-12-19

## Why this matters

Revisión `improve deep` del plan 095 (`b552683..391fcdc`). Dos cosas:

1. **El error sin red de una factura libre miente.** `server/arca.ts` arma los errores de red con un texto pensado para la
   factura de un pago: *"Sin conexión con ARCA. El pago quedó registrado y la factura pendiente: reintentá desde
   Transferencias cuando vuelva internet."* Ese texto llega tal cual a la ventana "Nueva factura" (y a la NC de una libre).
   Pero una libre no tiene pago, **no queda pendiente** (su rechazo no se lista, decisión del plan 095) y no está en
   Transferencias. El usuario puede creer que la factura quedó en cola y no volver a emitirla, o buscarla donde no está.
   Además, si el corte fue mientras se pedía el CAE, ARCA pudo haberla autorizado: hay que decirlo.
2. **"Ya lo revisé" queda armado al cambiar de emisor.** En `src/FacturaLibre.tsx`, cuando el servidor responde 409
   (`cuerpo.revisar`), el botón pasa a "Ya lo revisé: emitir igual" y el próximo envío manda `revisado: true`. Si el usuario
   cambia de emisor antes de reintentar, ese `revisado: true` saltea el control del plan 033 (regla 3) para un emisor
   cuyo aviso nunca vio.

## Current state

`server/arca.ts` (líneas 64-65 y ~100):

```ts
const SIN_RED = 'Sin conexión con ARCA. El pago quedó registrado y la factura pendiente: '
  + 'reintentá desde Transferencias cuando vuelva internet.';
...
    const e = new ErrorArca(`ARCA no está respondiendo (HTTP ${res.status}). El pago quedó registrado y la `
      + 'factura pendiente: reintentá desde Transferencias en un rato.', { tipo: 'red' });
```

`server/facturacion.ts`, dentro de `autorizar` (~línea 313):

```ts
  // Un ticket que ARCA no acepta se borra para que el próximo intento pida otro.
  const fallo = (err: unknown, fecha: string, request: string | null = null) => {
    if (esErrorDeToken(err)) descartarTicket(db, e);
    if (err instanceof ErrorArca && err.tipo !== 'config') guardar({ estado: 'rechazado', fecha, motivo: err.message, request });
    return err;
  };
```

`fallo` se usa en dos lugares: al pedir ticket/último autorizado (`throw fallo(err, fechaComprobante(...))`) y al pedir el
CAE (`throw fallo(err, cbteFecha, (err as ErrorArca).tipo === 'red' ? JSON.stringify(pedido) : null)`). Una factura libre y
la NC de una libre llegan a `autorizar` con `c.movimiento_id === null`.

`server/facturacion.test.ts`, test `'factura libre: un timeout pide revisar la próxima libre del emisor, no la factura de un pago'`
(~línea 552): solo verifica `status 502` en el primer intento, no el texto.

`src/FacturaLibre.tsx`: `const [revisar, setRevisar] = useState(false);`, el `Form` tiene
`onValuesChange={(c) => { if (c.fecha && ...) form.setFieldsValue(delMes(c.fecha)); }}`.

## Steps

### 1. Test que reproduce el mensaje equivocado (antes del fix)

En el test de timeout de la libre, cambiar la primera aserción por:

```ts
    const r0 = await llamar('POST', 'facturas/libre', libre());
    assert.equal(r0.status, 502);
    assert.doesNotMatch(r0.body.error, /pago|Transferencias/);
    assert.match(r0.body.error, /Nueva factura/);
```

Y en el test de NC de la libre (`'factura libre: la NC la anula entera…'`), si no tiene un caso sin red, no agregarlo: alcanza
con la libre (el fix cubre las dos por el mismo camino).

**Verify**: `node --test --test-name-pattern="factura libre" server/facturacion.test.ts` → el test de timeout **falla**
(el texto dice "El pago quedó registrado…").

### 2. Mensaje propio para la libre, en `autorizar`

En `fallo`, antes de guardar, si `c.movimiento_id === null` y el error es `ErrorArca` de `tipo === 'red'`, reemplazar
`err.message` por un texto para la libre. Dos textos según dónde falló (pasar un parámetro, p. ej. `pidiendoCae: boolean`,
o decidir por `request !== null`):

- Antes de pedir el CAE (ticket/último): `Sin conexión con ARCA: ${a ? 'la nota de crédito' : 'la factura'} no se emitió. Probá de nuevo en un rato${a ? '' : ' desde Nueva factura'}.`
- Al pedir el CAE (`request` no nulo): `ARCA no contestó: puede haber autorizado ${a ? 'la nota de crédito' : 'la factura'} igual. Antes de reintentar${a ? '' : ' desde Nueva factura'}, mirá en ARCA si quedó.`

(`a` = `c.asociado`, ya existe más abajo en `autorizar`; usar `c.asociado` dentro de `fallo`.) El `motivo` guardado pasa a ser el
texto nuevo: está bien, es lo que vio el usuario. No tocar `server/arca.ts`: los textos de pago siguen igual.

**Verify**: `node --test --test-name-pattern="factura libre" server/facturacion.test.ts` → los 6 pasan.

### 3. La ventana olvida "Ya lo revisé" al cambiar de emisor

`src/FacturaLibre.tsx`, en `onValuesChange`: si `'emisor_id' in c`, `setRevisar(false)` y `setError(undefined)`.

**Verify**: `npm run typecheck` limpio. A mano (opcional, carpeta de prueba): no hace falta ARCA; alcanza con leer el diff.

### 4. Cierre

`npm test` en verde (lo corre el hook). Commit patch con `commit-version`; en `ROADMAP.md`, sumar al ítem 14 (Factura libre)
una nota de la versión.

## STOP conditions

- `fallo` ya no existe o no recibe el `request` como hoy: STOP.
- El test de timeout de la libre ya no devuelve 502 en el primer intento: STOP.

## Out of scope

- Mostrar en Comprobantes una libre que quedó sin respuesta de ARCA (posible CAE perdido). Hoy solo aparece como aviso 409
  en la próxima libre de ese emisor. Es una decisión de producto (el plan 095 dejó los rechazos de la libre sin rastro);
  si se quiere, va en un plan aparte.
- Los textos de red de la factura de un pago (`server/arca.ts`).

## Maintenance

Si se agrega otro comprobante sin pago (p. ej. factura libre en lote), pasa por el mismo `fallo` y hereda el texto.
