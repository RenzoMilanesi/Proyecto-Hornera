# Plan 089: El Worker de WhatsApp guarda solo los mensajes al número del bot

> **Instrucciones para quien lo ejecute**: seguir los pasos en orden y correr cada verificación. Si pasa algo de "STOP",
> parar y avisar. Commit + push con la skill `commit-version` (patch). Al terminar, actualizar la fila en `plans/README.md`.
>
> **Drift check**: `git log --oneline -3 -- nube/whatsapp/worker.ts`. Escrito sobre `75bbe8a` (v0.70.1). Si `recibir` en
> `nube/whatsapp/worker.ts` ya no recorre `datos.entry[].changes[].value.messages`, STOP.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: 088, pasos 1 a 3 (hechos)
- **Category**: correctness
- **Planned at**: v0.70.1 (`75bbe8a`), 2026-12-14. Sale de la revisión `improve deep` de los pasos 1 a 3 del plan 088.

## Why this matters

Meta manda al webhook de una app los mensajes de **todos** los números de la cuenta de WhatsApp Business suscripta. Cada
cambio trae `value.metadata.phone_number_id`. Hoy `recibir` (`nube/whatsapp/worker.ts`, el bucle
`for (const { value } of changes)`) guarda cualquier mensaje sin mirar a qué número llegó.

Puede pasar que el número de los huéspedes (el de Stays) quede en la misma cuenta de Meta que el del bot, por ejemplo si
alguien conecta los dos al mismo portfolio. En ese caso:
- los huéspedes que escriben al número de Stays entran al Worker;
- Hornera los da de alta como contactos `pendiente`;
- el bot les contesta desde **el número del bot**: "Todavía no estás habilitado para anotar gastos…";
- el cron también les manda "Recibido. Lo anoto cuando la oficina se conecte."

Es un mensaje raro a un huésped, desde un número que no conoce.

## Steps

### Step 1: Filtrar por el número del bot

En `recibir`, antes de recorrer `value.messages`, saltear el cambio si
`value.metadata?.phone_number_id !== env.PHONE_NUMBER_ID`. Agregar `metadata?: { phone_number_id?: string }` al tipo
`Webhook`. Un comentario de una línea explica por qué: un mismo WABA puede tener otros números.

### Step 2: Test

En `nube/whatsapp/worker.test.ts`, `webhook()` arma el cuerpo sin `metadata`. Agregarle un parámetro `numero = '111'`, que
es el `PHONE_NUMBER_ID` de `entorno()`, y ponerlo en `value.metadata.phone_number_id`. Test nuevo: un webhook con
`numero = '222'` y firma válida devuelve 200, no guarda nada y no llama a Graph (`pedidos.length === 0`).

Antes del paso 1, el test nuevo tiene que **fallar** (guarda la fila). Después, pasar.

**Verify**: `node --test nube/whatsapp/worker.test.ts` → todos pasan. `npm test` → pasa.

## STOP conditions

- La documentación vigente de Meta (webhooks de WhatsApp, payload `messages`) no trae `metadata.phone_number_id`.

## Considerado y descartado (revisión de 088 pasos 1–3, `61a2fc3..75bbe8a`)

- **El cron le dice "Recibido" también a un contacto bloqueado o sin autorizar.** El Worker no sabe quién está
  autorizado. Pasarle la lista sería sincronizar dos bases por un caso raro: la PC apagada más de 10 min justo cuando
  escribe un desconocido. Al prender, el desconocido recibe el aviso de que no está habilitado.
- **Corte entre `cargarGasto` y el registro del mensaje.** Al volver, el mensaje se procesa de nuevo: llama otra vez a la
  IA y contesta "Ese ya estaba anotado" por el `origen`. No duplica plata; no vale una transacción alrededor de una
  llamada a la IA.
- **`JSON.parse` de un cuerpo inválido da 500 y Meta reintenta.** Solo llega con firma válida, o sea de Meta.
- **La foto se baja dentro del webhook.** Una de 1,9 MB tarda menos de un segundo, lejos del tiempo que Meta espera
  la respuesta.
