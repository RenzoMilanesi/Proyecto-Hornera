# Plan 094: El tope del monotributo se lee como plata en la auditoría, y test del emisor de producción sin facturas

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result
> before moving to the next step. If anything in "STOP conditions" occurs, stop and report — do not improvise. When done,
> update the status row for this plan in `plans/README.md`. Commit con la skill `commit-version` (patch).
>
> **Drift check (run first)**: `git diff --stat db09b0c..HEAD -- server/auditoria.ts server/auditoria.test.ts server/resumen.test.ts`
> Compare the "Current state" excerpts against the live code; on a mismatch, STOP.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 093 (hecho)
- **Category**: bug (presentación) + test
- **Planned at**: commit `db09b0c` (v0.73.2), 2026-12-17

## Why this matters

Revisión `improve deep` del plan 093 (`f952b4a..db09b0c`). Dos cosas chicas:

1. **La auditoría muestra el tope en centavos.** `editarEmisor`/`crearEmisor` (`server/emisores.ts`) auditan el objeto validado,
   que ahora trae `tope` en centavos. `valor()` en `server/auditoria.ts` formatea como plata solo las claves que matchean
   `PLATA`; `tope` no matchea, así que Herramientas → Auditoría muestra "Tope: 4515165941" en vez de
   "Tope del monotributo: $ 45.151.659,41".
2. **Falta el caso positivo del Resumen.** `server/resumen.test.ts` prueba que un emisor de baja y uno de homologación sin
   facturas no aparecen en "Facturado por emisor", pero no que un emisor **activo de producción sin facturas sí** aparece
   (con `mes: 0, anio: 0` y su tope). Es la mitad del `HAVING` de la consulta.

## Current state

`server/auditoria.ts` (alrededor de las líneas 56-92):

```ts
const CAMPOS: Record<string, string> = {
  importe_ars: 'Importe $', importe_usd: 'Importe US$', depto_id: 'Depto', ...
  movimiento_id: 'Pago', porOperaria: 'Por chica', operaria: 'Chica', adjunto_id: 'Comprobante n.º', adjuntos: 'Comprobantes n.º',
};
...
const PLATA = /importe|ajuste|tarifa|costo|servicio|cargo|adicional|prestamo|gestion|mantenimiento|cm_fee|precio|^total$/;
...
  if (PLATA.test(k)) return plata(v, k.includes('usd'));
```

`server/resumen.ts`, consulta `facturado` de `resumenHornera`:

```ts
    FROM emisor e LEFT JOIN (${SQL_FACTURADO}) f ON f.emisor_id = e.id
    GROUP BY e.id HAVING (e.activo AND e.ambiente = 'produccion') OR mes <> 0 OR anio <> 0 ORDER BY e.nombre`)
```

`server/resumen.test.ts`, test "resumen de Hornera: …": inserta `'De Baja'` (producción, `activo` 0) y `'Prueba'`
(homologación) sin facturas y termina con
`assert.deepEqual(h.facturado.map((f) => ({ ...f })), [{ emisor: 'Emisor Uno', tope: null, mes: 80000, anio: 100000 }]);`

## Steps

### 1. Auditoría: `tope` como plata y con su nombre

- `server/auditoria.ts`: en `CAMPOS` agregar `tope: 'Tope del monotributo'`; en `PLATA` agregar `|^tope$` al final
  (anclado: que no agarre otras claves con "tope").
- `server/auditoria.test.ts`: test nuevo, siguiendo el de "limpieza" (usa `auditar` + `listarAuditoria` con la `base()` del archivo):
  `auditar(db, 'emisor', 1, 'modificacion', { tope: null }, { tope: 4515165941 })` → `cambios` contiene
  `Tope del monotributo: — → $ 45.151.659,41`. Si `listarAuditoria` necesita el emisor para la referencia, insertarlo con
  datos ficticios (`'Emisor Uno'`, CUIT `'20111111112'`). Verificar el formato exacto de una modificación leyendo `cambios()`
  antes de fijar el string.

**Verify**: `node --test server/auditoria.test.ts` → pasa.

### 2. Resumen: el activo de producción sin facturas aparece

- `server/resumen.test.ts`, en el mismo test: sumar al `INSERT INTO emisor` un `('Sin Facturas', 'Sin Facturas SRL', '20444444442',
  'monotributista', 2, 'produccion', 1)` con `tope` 5000000 (agregar la columna `tope` a ese INSERT, NULL para los otros dos).
- La aserción final pasa a:
  `[{ emisor: 'Emisor Uno', tope: null, mes: 80000, anio: 100000 }, { emisor: 'Sin Facturas', tope: 5000000, mes: 0, anio: 0 }]`
  (orden por nombre).

**Verify**: `npm run typecheck` y `npm test` en verde.

## Done criteria

- `npm test` pasa con los dos tests nuevos/ajustados.
- `grep -n "tope" server/auditoria.ts` muestra la etiqueta y el `^tope$` del regex.

## STOP conditions

- `valor()` ya no usa `PLATA` (se refactorizó): parar e informar.

## Maintenance

Cualquier campo de plata nuevo en una tabla auditada necesita entrar en `PLATA` (o llamarse con alguna de sus palabras).
