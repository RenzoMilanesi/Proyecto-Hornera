# Planes — Hornera

Generados por `improve deep` sobre el scaffold de la fase 2 (2026-10-12),
sobre el commit `7ca8b0e` + el scaffold de la fase 2 todavía sin commitear.

| # | Plan | Prioridad | Esfuerzo | Depende de | Estado |
|---|---|---|---|---|---|
| 001 | [Una sola instancia sin error al reabrir](001-instancia-unica.md) | P1 | S | — | A TESTEAR |
| 002 | [API solo para pedidos dirigidos a la PC (DNS rebinding)](002-host-permitido.md) | P1 | S | — | A TESTEAR |
| 003 | [Backup con carpeta de respaldo si falla la configurada](003-backup-fallback.md) | P1 | S | — | A TESTEAR |
| 004 | [Backup también al apagar Windows](004-backup-apagado.md) | P2 | S | 003 | A TESTEAR |
| 005 | [Errores de la API como JSON corto](005-errores-json.md) | P2 | S | 002 | A TESTEAR |
| 006 | [Importar un mes anterior no pisa maestros](006-importar-mes-anterior.md) | P1 | S | — | A TESTEAR |
| 007 | [Rollback si falla una migración](007-migracion-rollback.md) | P3 | S | — | A TESTEAR |
| 008 | [Avisos repetidos sin advertencia de React](008-avisos-key.md) | P3 | S | — | A TESTEAR |
| 009 | ["Traer mes" solo borra lo que Stays ya no tiene](009-sync-no-borra-lo-devuelto.md) | P1 | S | — | A TESTEAR |
| 010 | [Credenciales ilegibles no rompen la pantalla](010-credenciales-ilegibles.md) | P3 | S | — | A TESTEAR |
| 011 | ["Traer mes" no borra reservas con datos cargados a mano](011-sync-conserva-ajustes.md) | P1 | S | — | A TESTEAR |
| 012 | [Importar el Excel de un mes ya traído de Stays](012-importar-sobre-periodo-de-stays.md) | P1 | S | — | A TESTEAR |
| 013 | [Moneda del propietario solo desde hojas de depto](013-moneda-del-propietario.md) | P1 | S | — | A TESTEAR |
| 014 | [Una sola regla de "reserva del período"](014-regla-reserva-en-periodo.md) | P2 | S | 011 | A TESTEAR |
| 015 | [Regresión de abril con importador + motor](015-regresion-motor-con-importador.md) | P2 | M | 013 | A TESTEAR |
| 016 | [Errores chicos de robustez](016-robustez.md) | P2 | S | — | A TESTEAR |
| 017 | [Tests de "traer mes", API y migración](017-tests-sync-y-api.md) | P2 | S | 011, 014 | A TESTEAR |
| 018 | [Seguridad preventiva de la API local y la ventana](018-seguridad-preventiva.md) | P3 | S | — | A TESTEAR |
| 019 | [CLAUDE.md, docs al día y tests que limpian](019-documentacion-y-dx.md) | P3 | S | 015 | A TESTEAR |
| 020 | [La comisión de una reserva se cobra una sola vez](020-comision-una-vez.md) | P1 | S | — | A TESTEAR |
| 021 | [No se cambian ajustes de reservas de un mes cerrado](021-ajustes-mes-cerrado.md) | P2 | S | — | A TESTEAR |
| 022 | [Avisar cuando el saldo viene de un mes que no es el anterior](022-aviso-mes-salteado.md) | P3 | S | — | A TESTEAR |
| 023 | [La comparación con el Excel se borra al recalcular](023-comparacion-vieja.md) | P3 | S | — | A TESTEAR |
| 024 | [El saldo de una cuenta arranca en su "Saldo inicial"](024-saldo-cuenta-desde-saldo-inicial.md) | P1 | S | — | A TESTEAR |
| 025 | [No se paga un mes cuyo saldo ya pasó al siguiente cerrado](025-no-pagar-saldo-arrastrado.md) | P1 | S | — | A TESTEAR |
| 026 | [Cotización del dólar junto con "traer mes"](026-cotizacion-dolar-api.md) | P2 | M | — | A TESTEAR |
| 027 | [La terminal no queda trabada si el servidor responde con error](027-terminal-sin-salida-ante-error-http.md) | P2 | S | — | A TESTEAR |
| 028 | [Historial de pagos por depto y por propietario](028-historial-de-pagos.md) | P2 | M | — | A TESTEAR |
| 029 | [La cotización manual no se pisa en carrera; aviso de "Pedir a la API"](029-cotizacion-carrera-y-aviso.md) | P3 | S | 026 | A TESTEAR |
| 030 | [El descuento sobre el dólar cripto tiene que ser menor a 100 %](030-descuento-dolar-menor-a-100.md) | P2 | S | — | A TESTEAR |
| 031 | [Facturación electrónica con ARCA (honorarios a propietarios)](031-facturacion-arca.md) | P2 | L | — | A TESTEAR (8 etapas hechas) |
| 032 | [Una nota de crédito siempre dice qué factura anula](032-nota-credito-con-asociado.md) | P3 | S | 031 (etapa 1) | A TESTEAR |
| 033 | [Fechas de servicio en facturas y NC, y CAE perdido por timeout](033-arca-fechas-servicio-y-cae-perdido.md) | P2 | S | 031 (etapa 2) | A TESTEAR |
| 034 | [El ticket de acceso de ARCA no viaja en los backups](034-ticket-arca-fuera-de-backups.md) | P3 | S | 031 (etapa 3) | A TESTEAR |
| 035 | [Pantalla "Comprobantes": facturas y NC emitidas, mes a mes](035-pantalla-comprobantes.md) | P2 | M | 031 (etapas 1-7) | A TESTEAR |
| 036 | [Lo facturado en ARCA dentro de Hornera, para no facturar dos veces](036-mis-comprobantes-arca.md) | P2 | M | 031, 035 | A TESTEAR |
| 037 | [Importar los gastos varios (Excel "Comprobantes Hornera")](037-importar-gastos-varios.md) | P2 | S | — | A TESTEAR |
| 038 | [Reimportar los gastos varios no duplica lo editado a mano](038-gastos-reimportar-tras-editar.md) | P2 | S | 037 | A TESTEAR |
| 039 | [El manual y la guía de prueba explican la cuenta de la liquidación](039-manual-cuenta-liquidacion.md) | P2 | S | — | HECHO |
| 040 | [La pantalla Liquidación de un mes cerrado muestra lo guardado al cerrar](040-liquidacion-cerrada-desde-snapshot.md) | P1 | M | — | A TESTEAR |
| 041 | [La cuenta de la liquidación cierra al peso con el saldo](041-cuenta-cierra-al-peso.md) | P2 | S | 040 (mismo archivo) | A TESTEAR (opción A) |
| 042 | [Barra del reparto: manual al día, deptos en dólares e ingresos negativos](042-barra-reparto-pulido.md) | P2 | S | — | HECHO |
| 043 | [El manual y la guía de prueba explican la auditoría por usuario](043-manual-auditoria.md) | P2 | S | 042 (manual) | TODO |
| 044 | [Auditoría: nombre de PC que choca con una terminal, pagos en dólares viejos y texto del ROADMAP](044-auditoria-pulido.md) | P3 | S | — | TODO |
| 045 | [Anular los gastos ajenos (CAY, LAU, CASEST…) que ya se importaron como gasto de Hornera](045-gastos-ajenos-ya-importados.md) | P2 | S | — | HECHO |
| 046 | [Saldado por fuera: el PDF del mes y el "hasta" sin validar](046-saldado-fuera-pulido.md) | P2 | S | — | HECHO |
| 047 | [Guardar los gastos ajenos (CAY, LAU, CAY/LAU, CASEST, CASA) y verlos en "Gastos personales"](047-gastos-ajenos-guardados.md) | P2 | M | 045 | HECHO |
| 048 | [Elegir desde la app la carpeta de las copias de seguridad](048-carpeta-de-copias.md) | P2 | M | — | A TESTEAR |
| 049 | [Ficha del depto y Vencimientos: decisiones, manual y test de rutas](049-ficha-del-depto.md) | P2 | S | — | HECHO |
| 050 | [Foto diaria del calendario de Stays (precio y disponibilidad por noche)](050-foto-calendario-stays.md) | P3 | M | — | TODO |
| 051 | [Noches no disponibles a partir del calendario de Stays](051-bloqueos-desde-calendario.md) | P2 | M | 050 | TODO |
| 052 | [PDF del propietario: ocupación que se entiende con sus renglones](052-ocupacion-pdf-legible.md) | P3 | S | — | TODO |
| 053 | [Test: alojamiento y métricas de un mes cerrado con detalle](053-test-alojamiento-mes-cerrado.md) | P3 | S | — | TODO |
| 054 | [Elasticidad: calcular solo con meses cerrados](054-elasticidad-solo-meses-cerrados.md) | P2 | S | — | TODO |
| 055 | [DECISIONES: sacar la elasticidad de "Quedan afuera del sistema"](055-decisiones-elasticidad-contradiccion.md) | P3 | S | — | TODO |
| 056 | [Test: elasticidad contra el mismo mes del año anterior](056-test-elasticidad-anual.md) | P3 | S | 054 | TODO |
| 057 | [Limpieza: importar las horas del Form y liquidar con división por chica](057-limpieza-horas-y-liquidaciones.md) | P1 | L | — | A TESTEAR |
| 058 | [Lavandería: cada pago como gasto de la empresa](058-lavanderia.md) | P2 | S | 057 | TODO |
| 059 | [El pago de una liquidación de limpieza no se edita desde Movimientos](059-pago-limpieza-no-editable.md) | P2 | S | 057 | A TESTEAR |
| 060 | [El manual explica el menú nuevo y la pantalla Resumen Hornera](060-manual-menu-hornera.md) | P2 | S | — | HECHO (v0.41.1: manual revisado completo) |
| 061 | [Asistente con IA (Claude) para consultar la app: fase 1, solo lectura](061-asistente-ia.md) | P2 | L | — | HECHO (fase 1 validada el 2026-10-24, v0.47.2; la fase 2, acciones, es otro plan) |
| 062 | [Una conversación del asistente se puede retomar después de actualizar la app](062-ia-historial-tras-actualizar.md) | P1 | S | — | HECHO (v0.42.4) |
| 063 | [Una consulta SQL del asistente no puede congelar el servidor](063-ia-consulta-sql-worker.md) | P1 | M | — | HECHO (v0.42.5; falta probar en el .exe) |
| 064 | [Lo que devuelve una herramienta del asistente tiene tope de tamaño](064-ia-tope-tamano-resultados.md) | P2 | S | — | HECHO (v0.42.6) |
| 065 | [El costo se ve también cuando contesta el modelo de respaldo](065-ia-precios-modelos-respaldo.md) | P3 | S | — | HECHO (v0.42.7) |
| 066 | [Bajar el costo de cada pregunta al asistente](066-ia-costo-por-pregunta.md) | P2 | S | — | HECHO (v0.46.0; falta probar con la API real) |
| 067 | [El asistente sabe que los sellos llevan offset](067-ia-sellos-con-offset.md) | P3 | S | — | HECHO (v0.47.1) |
| 068 | [Asistente, fase 2: acciones con confirmación y comprobantes adjuntos](068-asistente-acciones.md) | P2 | L | 061 | HECHO (validado con la API real el 2026-10-24, v0.51.7) |
| 069 | [Acciones del asistente: cuatro ajustes de la revisión del plan 068](069-ia-acciones-pulido.md) | P2 | S | 068 | HECHO (v0.51.1) |
| 070 | [Campanita de avisos: pulido](070-avisos-pulido.md) | P3 | S | — | HECHO (v0.52.0) |
| 071 | [Panel del asistente: hoy/ayer en hora local, tope del ancho y Recientes con teclado](071-asistente-panel-pulido.md) | P2 | S | — | HECHO (v0.52.4) |
| 072 | [Pantallas que quedan angostas con el asistente abierto](072-pantallas-angostas-con-asistente.md) | P3 | S | — | HECHO (v0.52.6) |
| 073 | [Servidor en la bandeja: reinicio visible y textos al día](073-bandeja-pulido.md) | P2 | S | — | HECHO (v0.53.0) |
| 074 | [Terminal "Conectando…": textos al día y sin rechazos sueltos](074-terminal-conectando-pulido.md) | P3 | S | — | HECHO |
| 075 | [La terminal avisa el corte del servidor en pleno uso y vuelve al código si la revocan](075-terminal-corte-en-uso.md) | P1 | M | — | HECHO (v0.53.3) |
| 076 | [Recargar sin servidor reintenta solo, y el puerto ocupado se explica](076-terminal-recarga-y-puerto.md) | P2 | S | — | HECHO (v0.53.4) |
| 077 | [Resumen con gráficos: evolución año contra año y ranking por RevPAR](077-resumen-graficos.md) | P2 | M | — | TODO (se hizo en v0.54.0 y se revirtió el 2026-10-25: queda para más adelante) |
| 078 | [Colores y tamaños solo del tema (y que no se vuelva a desordenar)](078-estilos-un-solo-tema.md) | P2 | M | — | HECHO (v0.53.10) |
| 079 | [La tolerancia de "Comparar con el Excel" solo se guarda si cambió](079-tolerancia-sin-guardados-de-mas.md) | P3 | S | — | HECHO |
| 080 | [El cruce automático de la tarjeta solo vincula pares únicos](080-cruce-tarjeta-solo-pares-unicos.md) | P1 | S | — | HECHO (v0.58.1) |
| 081 | [Los gastos cargados desde la tarjeta quedan marcados y no se duplican al desvincular](081-gasto-de-tarjeta-marcado.md) | P2 | S | — | HECHO (v0.58.2) |
| 082 | [Facturar en lote los pagos del mes que no tienen factura](082-facturacion-masiva.md) | P2 | M | 031, 033, 036 | A TESTEAR (v0.59.1) |
| 083 | [Esc no cierra el lote de facturas mientras emite](083-lote-facturas-esc.md) | P2 | S | 082 | HECHO (v0.59.2) |
| 084 | [Mandar por mail, en lote, la liquidación y la factura de cada propietario](084-envio-mails.md) | P2 | M | 082 | A TESTEAR (v0.61.2) |
| 085 | [Ajustes del envío de mails (ventana de la cuenta en bucle, mails del Excel, letra, límite de Gmail)](085-mails-ajustes.md) | P1 | S | 084 | HECHO (v0.61.3) |
| 086 | [Gastos por Telegram: bot propio con IA dentro de Hornera](086-gastos-por-telegram.md) | P2 | L | — | DESCARTADO (v0.68.2: se sigue con WhatsApp; solo quedó el paso 1, la carga de gastos fuera del importador) |
| 088 | [Gastos por WhatsApp: bot propio con IA y un intermediario en la nube](088-gastos-por-whatsapp.md) | P2 | L | paso 0 (cuentas de Meta y Cloudflare, número) | EN CURSO (pasos 1–3, v0.70.1) |
| 089 | [El Worker de WhatsApp guarda solo los mensajes al número del bot](089-whatsapp-solo-el-numero-del-bot.md) | P2 | S | 088 | HECHO (v0.70.2) |
| 090 | [La marca "va a Costos" queda en cada gasto: los meses cerrados no cambian](090-gastos-a-costos-en-meses-cerrados.md) | P1 | M | — | HECHO (v0.71.0) |
| 091 | [Comprobantes de transferencias en pagos y adelantos, y en el mail](091-comprobantes-de-transferencias.md) | P1 | L | — | HECHO (v0.72.0–v0.72.3) |
| 092 | [Comprobantes: gracia al destildar, adjuntar desde Movimientos en meses cerrados, tests de rutas](092-comprobantes-ajustes.md) | P2 | S | 091 | HECHO (v0.72.4) |
| 093 | [Tope del monotributo por emisor: barra de lo facturado en el año y aviso al facturar](093-tope-monotributo.md) | P1 | M | 031, 036, 082 | HECHO (v0.73.0–v0.73.2) |
| 094 | [El tope se lee como plata en la auditoría; test del emisor de producción sin facturas](094-tope-en-auditoria.md) | P2 | S | 093 | HECHO (v0.73.3) |
| 095 | [Factura libre: a un tercero o a un propietario, por otra cosa que los honorarios de un pago](095-factura-libre.md) | P1 | L | 031, 033, 035, 093 | HECHO (v0.75.0–v0.75.3) |
| 096 | [El error de red de una factura libre no habla de un pago; "Ya lo revisé" se olvida al cambiar de emisor](096-libre-sin-red.md) | P1 | S | 095 | HECHO (v0.75.4) |

Planes 062–065: revisión `improve deep` de los pasos 0–4 del plan 061 (`fba59f6`, 2026-10-23), a hacer antes del paso 5. Descartado: `dbstat` (solo tamaños de páginas, no datos), `sqlite_dbpage` (no está compilado), `pragma_table_info` y `load_extension` (bloqueados por el authorizer, probado); claves de deptos guardadas en `conversacion_ia` (ya están en la misma base, en `depto_clave`); el esquema de `consulta_sql` se arma en cada pregunta (unas 60 consultas a `sqlite_master`, despreciable); tercera copia del patrón `safeStorage` en `electron/main.ts` (no vale abstraerlo).

Revisión `improve deep` de los pasos 5, 6 y 10 del plan 061 (`9d573eb..e5c69b7`, 2026-10-23): sin hallazgos que justifiquen un plan. Descartado: dos mensajes `user` seguidos tras el tope de 10 vueltas (la API los une); el candado de 409 se toma antes de validar que la conversación sea de la PC (solo demora a quien pregunta por una ajena); `mesVisto` escrito al dibujar (App siempre se redibuja antes que la pantalla); timeout del SDK sin streaming (16000 tokens estiman 450 s, debajo de los 10 min); una terminal re-emparejada con el mismo nombre ve el historial de la anterior (igual que la auditoría: el usuario es el nombre de la PC).

Revisión `improve deep` del plan 066 (`548d5f2..a0accf2`, 2026-10-23): sin hallazgos que justifiquen un plan. Descartado: esfuerzo por mensaje (`mid-conversation-output-config`) para "Pensar más" en la misma conversación (beta, y deja el esfuerzo alto pegado a lo que sigue); recargar el manual sin reiniciar (cambia solo con una versión nueva). Queda para el paso 9 del 061: ver con la API real que las preguntas de uso llamen a `manual` y no contesten de memoria.

Revisión `improve deep` de los sellos con offset (`65956b9`, v0.47.0, 2026-10-24): plan 067. Descartado: `json_extract` de la migración sobre `auditoria.despues_json` (siempre lo escribe `JSON.stringify`); un sello local que coincida justo con el de una importación del Excel (improbable y la diferencia es de 3 h en un dato informativo); offset fijo `-03:00` en la migración contra el de la PC en `sello()` (Argentina no tiene horario de verano).

Revisión `improve deep` del plan 067 (`fca5b75`, v0.47.1, 2026-10-24): sin hallazgos. Verificado: `auditoria` no está entre las tablas ocultas al asistente (`OCULTAS` = terminal, configuracion), así que nombrarla no filtra nada; `substr` pasa el authorizer de `consulta_sql`; la descripción sigue fija entre preguntas (no rompe el caché) y suma unos 60 tokens.

Plan 061: definido con `grill-me` el 2026-10-23 (sobre `7baa8c5`). La fase 2 (acciones con confirmación) va en un plan aparte, después de probar la fase 1.

Plan 060: revisión `improve deep` del grupo HORNERA y Resumen Hornera (definido con `grill-me` el 2026-10-23, sobre `dcc7481`). Descartado: el Disponible no descuenta vencimientos (no tienen importe cargado; la pantalla lo aclara); lo pendiente a propietarios mira solo el último mes cerrado (lo anterior ya se arrastró a ese saldo); NC de factura de crédito electrónica 203/208/213 (marcado `ponytail:` en `SQL_FACTURADO`, Hornera no las usa); evolución recalcula cada mes cerrado (pocos meses, como en el Resumen).

Planes 051–053: revisión `improve deep` de las métricas del glosario (`fcbdf9e`) y del plan 050, 2026-10-23. Corregido en el plan 050: la escritura iba en una transacción abierta mientras se esperaba a Stays (ahora baja todo y después escribe). Anotado en DECISIONES (sin plan): el ADR parte de lo cobrado neto de la comisión de MP/PayPal. Descartado: Evolución recalcula los saldos de cuentas por cada mes (pocos meses, no se nota); bloqueos y estadías del propietario contados dos veces (los bloqueos no se cargan); restar el propietario en meses del Excel (B26 también los incluye, lo confirma la regresión).

Planes 054–056: revisión `improve deep` de la elasticidad (`4a42a69`), 2026-10-23. Descartado: el mes abierto se calcula dos veces por consulta (con 054 desaparece); pedir un mes inexistente no rompe (`resumenDelMes` falla antes con un error claro); `mesAnterior` cruza bien el cambio de año.

Los planes 001 a 030 están implementados y con tests; quedan **a testear** a mano en la próxima sesión (ver checklist en `ROADMAP.md`).

Auditoría `improve deep` de todo el sistema, 2026-10-21 (sobre `1290f60`): el usuario pidió implementar los hallazgos en la misma sesión, sin planes aparte (A TESTEAR):
ARCA no factura dos veces (un reintento que falla antes del CAE no tapa el intento sin respuesta, otro emisor también pide revisar, corte al leer la respuesta);
modales de alta sin doble envío (`useUnaVez`); coma decimal en cotización y porcentajes; no se anula un pago cuyo saldo ya pasó a un mes cerrado;
la moneda queda en el snapshot de la liquidación (migración 12 → 13); cotización provisoria guardada aparte (13 → 14) y sin escribir en un mes que se cerró
mientras se esperaba a la API; "traer mes" no escribe si el mes se cerró durante la descarga; Historial ofrece la factura al pagar; errores de carga visibles
y aviso sin meses; gastos varios con identidad sin depto ni monto (14 → 15) y avisos con el renglón real; recargar el mismo certificado conserva el ticket de ARCA;
`npm run dist` corre typecheck y tests; CLAUDE.md y DECISIONES al día.
Descartado por el usuario: `npm run dev` sirve archivos del repo a la LAN sin emparejar (solo en desarrollo).
Para decidir con los dueños: saldo arrastrado cuando el depto cambia de dueño (hoy pasa al nuevo); "traer mes" que cambia pagos o fechas de una reserva ya liquidada en un mes cerrado (se puede perder la parte del mes anterior; confirmar si el Excel hacía lo mismo).
Para más adelante (riesgos chicos): horas UTC en importación y sync; workers de Stays que siguen tras un error y 5xx sin reintento; token de terminal en claro y por 10 años; "Saldo inicial" con depto que reemplaza el arrastre sin aviso; Historial con dos meses abiertos; `v_saldo_cuenta` descuenta comisión de todo medio; filas de CORRIENTE con importe en texto se pierden sin aviso; fechas B3/B4 del Excel sin validar; paginación de owners/payment-providers de Stays sin verificar; error boundary; Electron 44.9.x.
Plan 038: revisión `improve deep` del plan 037 (gastos varios), 2026-10-21. Descartado: una transacción por fila (reimportar completa sin duplicar); el corte de gastos del período no se aplica (nadie lo usa hoy); importar sin vista previa (cada gasto se anula desde Movimientos).
Plan 035: feature pedida por el usuario, definida con `grill-me` el 2026-10-19 (hoy una NC emitida no se ve en ningún lado de la app). Implementado el 2026-10-20 (v0.25.0). Revisión `improve deep` del diff: sin plan nuevo; sumado en la misma tarea el test de la NC rechazada pendiente. Descartado: neto del mes que mezcla prueba y producción (solo con la app sin instalar); un rechazo con otro tipo de comprobante que el aprobado (cambio de condición IVA) sigue listado, como dice la definición del plan.
Plan 031 etapa 7: revisión `improve deep` del diff (PDF de la factura), 2026-10-19: sin plan nuevo. Descartado: la alerta de `npm audit` de `node-forge` (GHSA-86w9-cpqp-85rv, verificación de firmas PKCS#1; Hornera solo firma el CMS y compara el módulo de la clave); decodificar el QR en los tests (lo arma `qrcode`, el test valida el SVG y `qrArca` ya tiene el suyo).
Plan 031 etapa 6: revisión `improve deep` del diff (anulación y NC), 2026-10-19: sin plan nuevo; corregido en la misma etapa: la NC se podía pedir para la factura de un pago vigente (la fila quedaba "emitida"). Descartado: ofrecer la NC desde Movimientos (ahí solo se anula en el mes abierto).
Plan 031 etapa 5: revisión `improve deep` del diff (factura al pagar), 2026-10-19: sin plan nuevo; corregido en la misma etapa: la regla 3 del plan 033 volvía a pedir revisión después de un intento ya revisado (ahora mira solo el último intento) y un rechazo en producción quedaba tapado por una factura de prueba en la fila del pago. Descartado: emitir desde una terminal (la clave queda en el servidor, como "Probar"); auditar los rechazos (ya quedan en `comprobante`); respuestas viejas de la propuesta al cambiar de emisor en el modal (solo cambia "ya facturado").
Plan 031 etapa 4: revisión `improve deep` del diff (datos fiscales y padrón), 2026-10-19: sin plan nuevo; el padrón prefería un emisor de producción sin certificado (corregido en la misma etapa). Descartado: cachear la constancia como Roble (consulta manual y rara), DNI para exentos (ARCA lo acepta en Factura C).
Plan 034: revisión `improve deep` de la etapa 3 del plan 031 (emisores), 2026-10-19. Descartado: "Probar" y editar un emisor desde una terminal (no exponen la clave; cargar el certificado sí es solo en el servidor); descifrar la clave en cada GET /api/emisores (DPAPI local, dos emisores).
Plan 033: revisión `improve deep` de la etapa 2 del plan 031 (transporte ARCA), 2026-10-19. Descartado: `tls.DEFAULT_CIPHERS` global (decisión de Roble, documentada: solo saca DH, no baja el SECLEVEL); `desglosarIva` con una sola alícuota (Hornera factura una línea, honorarios).
Plan 032: revisión `improve deep` de la etapa 1 del plan 031 (esquema), 2026-10-16. Descartado: FKs de `comprobante` sin ON DELETE (nada borra períodos, deptos, propietarios ni movimientos; no hay REPLACE); formato de `fiscal_doc_nro` (lo valida la etapa 4 en la API).
Plan 031: feature pedida por el usuario, definida con `grill-me` el 2026-10-16 (decisiones en el plan). Base: la integración ARCA de Roble.

Planes 006-008: revisión `improve deep` del importador (fase 3), 2026-10-12.
Planes 009-010: revisión de la sincronización con Stays (fase 4), 2026-10-12.
Plan 029: revisión `improve deep` del plan 026, 2026-10-16. Descartado: el importador deja `usd_cotizacion_fecha` vieja al pisar un período (inofensivo: queda fuente `manual` y el período cerrado).
Plan 030: revisión `improve deep` de las variables operativas, 2026-10-16. Descartado: "Recalcular" con un campo vacío deja NaN (el servidor lo rechaza con 400, no se guarda nada); editar la comisión de un depto no toca meses cerrados (la hoja usa el snapshot).
Plan 028: feature pedida por el usuario, definida con `grill-me` el 2026-10-14 (decisiones en el plan).
Plan 027: revisión de la fase 5d (servidor/terminal), 2026-10-13.
Plan 025: revisión de cierre, transferencias y PDF (fase 5c), 2026-10-12.
Plan 024: revisión de movimientos y cuentas (fase 5b), 2026-10-12.
Planes 020-023: revisión de la liquidación del mes abierto (fase 5a), 2026-10-12.
Planes 011-019: auditoría `improve deep` de las fases 1-4, 2026-10-12. Orden: 011 → 019.

Orden recomendado: 001 → 002 → 003 → 004 → 005. 004 reutiliza la función
`respaldar` de 003; 005 agrega middlewares al final de `crearApp`, después del
de 002.

## Considerados y descartados
- Fase 6 (revisión 2026-10-13, sin hallazgos para planificar): el resultado de Hornera no suma filas HOR/CAN de CORRIENTE porque el importador las descarta con aviso; en abril 2026 no hay ninguna. Revisar si aparecen en otros meses. La definición del resultado queda como pregunta a los dueños (DECISIONES, "Pendiente").
- Fase 5d: datos que no se actualizan solos entre PCs (sin WebSocket) y PDF que quedan en el servidor si los pide una terminal: decididos y documentados en DECISIONES ("Red").
- Fase 5d: el nombre de la terminal en la auditoría lo elige la terminal (se puede repetir o imitar): la auditoría no es un control de seguridad, no hay login.
- Saldo de cuenta solo con pagos "completed" (la liquidación cuenta todo lo no "pending"): a propósito, la cuenta muestra la plata que ya entró.
- Conceptos con errores de tipeo se dan de alta solos: cómodo para cargar; si se ensucian, una pantalla para depurarlos.
- Cambiar la moneda de un medio de pago con pagos cargados: es para corregir; no toca meses cerrados.
- Aviso de tamaño del bundle de Vite: app de escritorio local, no viaja por red.
- CORS: el navegador ya bloquea leer respuestas de otro origen; el único vector
  de lectura es DNS rebinding (plan 002).
- Avisar fechas de CORRIENTE fuera del período (p. ej. pagos de D25 y PRO
  tipeados 10/11/2025): descartado por el usuario, se importan tal cual.
- Efectivo en Stays cuenta como ARS: Stays no informa la moneda del pago, los
  scripts hacían lo mismo y la moneda del medio se edita en la app (la sync no la pisa).
- Traer un mes anterior a los importados crea un período abierto: se avisa; caso raro.
- Tests del importador con un Excel sintético: hoy usan el export real (no está
  en git) y se saltean sin él. Retomar cuando llegue otro mes con variaciones.
- "Traer mes" modifica reservas de meses cerrados por importación: el snapshot de la
  liquidación guarda sus totales; no se ve afectado.
- Fechas de fin de mes que se corren al crear un período: los parámetros se editarán en la fase 5.
- Excel malicioso que cuelga la app: son archivos propios.
- Import/sync bloquean la ventana: abril tarda ~260 ms; medir si crece.
- Cerrar la app durante un "traer mes": falla antes de escribir, no deja nada a medias.

## Pendiente de verificar (sin plan)
- Que Electron empaquetado (asar) corra los `.ts` con type stripping. Verificar
  al armar el instalador; si no, compilar `electron/` y `server/` con `tsc`.

## Decisiones pendientes del usuario (auditoría 2026-10-12)
- Reescribir el historial de git para sacar un nombre y un DNI reales (commits 5df0021 a 589b9b1).
- Backups en texto plano en Drive y `reserva.raw_json` con datos de huéspedes que la app no usa.
- Montos reales de abril fijados en `server/importador/excel.test.ts`.
- Skills de terceros versionados en `.claude/skills/` (difieren de las copias del usuario).

## Para más adelante
- Estados de pago reales de Stays (hoy cuenta todo lo que no es "pending").
- Redondeo a centavos al guardar la liquidación del motor (fase 5).
- Fuses de Electron e integridad del asar al armar el instalador.

Revisión `improve deep` del plan 068 pasos 1 a 6 (`5282eae..2a56f0c`, 2026-10-24): plan 069 (anular pagos desde el asistente, header de propuesta ajena, nosniff, tests de confirmar). Descartado: comparar con el "antes" al guardar desde Editar (la persona ve lo que guarda) y no reenviar adjuntos viejos (van en el prefijo cacheado).

Revisión `improve deep` de la campanita de avisos (sobre `6ec62f8`, 2026-10-24): plan 070 (certificado de homologación, claves por parte, filas con teclado). Descartado: índice para `datetime(auditoria.fecha)` (escaneo chico, cada minuto) y la copia que lleva el `backup.error` anterior (lo borra la próxima copia).

Revisión `improve deep` del rediseño del panel del asistente (`61d882d`, v0.52.1, 2026-10-24), extendida a todo `src/` buscando lo mismo: planes 071 y 072. Descartado: arrastrar el borde re-renderiza toda la pantalla (`actual.vista` es el mismo elemento y React no la vuelve a dibujar); el `autoFocus` del campo (es lo buscado al abrir); fechas de certificados en `emisores.ts:140` / `Emisores.tsx:21` (UTC contra UTC); el resto de `toISOString().slice(0, 10)` del servidor (aritmética de fechas sin hora, en UTC a propósito).

Revisión `improve deep` del modo bandeja del servidor (sin commitear sobre `c6b62fd`, 2026-10-24): plan 073 (reiniciar sin `--oculto`, textos de "al cerrar"). Descartado: la entrada de inicio que queda al desinstalar (Windows la ignora).

Revisión `improve deep` de la pantalla "Conectando…" de la terminal (sin commitear sobre `71c7adc`, 2026-10-25): plan 074 (textos del manual y la guía, `loadFile` reemplazada sin rechazo suelto). Descartado: un `HEAD` que no llega a la app (cualquier respuesta sirve; un 403 lo explica `did-navigate`) y el loop con la ventana cerrada (cerrar la última ventana sale de la app).

Revisión `improve deep` de terminales y reconexión al servidor (`2752357`, v0.53.2, 2026-10-25; `electron/main.ts`, `electron/terminal.html`, `server/terminales.ts`, middleware de `server/app.ts`, `src/api.ts`, `src/App.tsx`, `src/Emparejar.tsx`, `src/Terminales.tsx`): planes 075 y 076, independientes. Descartado: el token por HTTP sin cifrar en la LAN (decisión de la fase 5d en DECISIONES.md; la clave de Stays ya no viaja), quemar el código de emparejamiento con 5 errores (lo regenera el servidor), probar el loop de `conectar` con tests (es Electron puro; se prueba a mano) y mDNS/WebSocket (DECISIONES.md los deja para cuando hagan falta).

Revisión `improve deep` del plan 078 (`d1151db..aeb14cd`, v0.53.5–v0.53.10, 2026-10-25): sin planes nuevos. Descartado: el test de colores también agarraría un ancla `href="#add"` (no hay ninguna; se ajusta si aparece) y no mira `src/*.ts` ni subcarpetas (hoy no hay colores ahí); `index.html` conserva 14 hex con casi-duplicados (`#F5EFE9`/`#F5F0EB`/`#F6EEE7`, `#D9CFC4` contra el `#D9CFC2` del tema): diferencias invisibles, se unifican si se toca ese CSS; la ayuda de cada pantalla pasó de `#4A3F37` al gris secundario del tema (más claro, 5,3:1 sobre el fondo: cumple AA, a propósito); `fecha` con `slice(0, 10)` en Emisores da lo mismo (`vence` ya es `YYYY-MM-DD`).

Revisión `improve deep` de Tarjetas (v0.58.0, 2026-11-26; `server/tarjeta.ts`, `src/Tarjetas.tsx`, migración 25 → 26, aviso del importador): planes 080 y 081, independientes. Descartado: dos importaciones del mismo resumen a la vez (`guardarResumen` es sincrónico: el chequeo y el alta no se intercalan en Node), `isEvalSupported` de pdfjs (la v6 ya no evalúa código del PDF) y vincular consumos a gastos de meses cerrados (no cambia plata ni liquidaciones).

Revisión `improve deep` del plan 082 (`edc66e2..013b3d2`, v0.59.0–v0.59.1, 2026-11-26; `aFacturar`, ruta `/api/facturas/a-facturar`, `FormLoteFacturas`, status en `src/api.ts`): plan 083. Descartado: N consultas por pago en `aFacturar` (decenas de pagos por mes; marcado `ponytail:`), emitir con un emisor por fila de otro ambiente que el del lote (`emitir` revalida todo), un "Ya se está emitiendo" por otra PC a mitad del lote (la fila queda con el error y se reintenta), seguir con el resto después de un "revisar en ARCA" (la regla 3 del plan 033 es por pago) y la falta de tests del bucle de la UI (no hay tests de componentes; probado a mano con un ARCA falso, incluido el corte de red).

Revisión `improve deep` del plan 084 (`97ff97d..c713e31`, v0.61.0–v0.61.2, 2026-11-26; `server/mails.ts`, rutas `/api/mails/*`, mailer de `electron/main.ts`, `FormLoteMails`/`FormCuentaMail`): plan 085. Descartado: un mail aceptado por Gmail con la respuesta cortada queda como error y se puede reenviar (duplicado inofensivo), dos PC mandando el mismo lote a la vez (raro; el lote marca "enviado el …") y `aEnviar` recalculado por cada envío (decenas de propietarios). Sin probar en vivo: el camino real de Electron (`safeStorage` + nodemailer contra smtp.gmail.com), que necesita la cuenta de la oficina.

Revisión `improve deep` de "gastos que van a Costos" (sin commitear sobre `28bb46e`, 2026-12-14; `concepto.es_costo`, `servicio.ts`, `hoja.ts`, `Liquidacion.tsx`, `Imprimir.tsx`): plan 090. Descartado: "Comparar con el Excel" marca diferencia de comisiones en un mes con gastos-costo (esperable: el Excel no los tiene ahí), no hay pantalla que liste qué conceptos van a Costos (se ve con la etiqueta "En Costos" en cada gasto; se agrega si hay muchos) y el asistente IA no sabe marcar conceptos (no hace falta).

Revisión `improve deep` del plan 091 (`0f07fc0..95ceab7`, v0.72.0–v0.72.3, 2026-12-16): plan 092. Descartado: el límite de ~18 MB de adjuntos por mail frena todo el mail de ese propietario (las fotos llegan achicadas a ~300 KB y los PDF del banco son chicos; se mira si pasa), propuestas del asistente guardadas antes de v0.72.0 con `adjunto_id` pierden el comprobante al confirmarlas (duran minutos), el comprobante del asistente aparece como "comprobante #N" en Editar (cosmético) y `adjunto_movimiento` visible para el SQL del asistente (solo ids y fechas).

Revisión `improve deep` del plan 093 (`f952b4a..db09b0c`, v0.73.0–v0.73.2, 2026-12-17; `emisor.tope`, `facturadoDelAnio`, Resumen Hornera, `BarraTope`, avisos al facturar): plan 094. Descartado: `GET /api/emisores` suma lo facturado en cada pedido, también desde la campanita (decenas de comprobantes por mes); un PUT de emisor sin `tope` lo borra (la única pantalla que edita emisores siempre lo manda y las terminales usan la interfaz del servidor); en el lote, una fila que falló sin "revisar" sigue sumando (sigue marcada para reintentar); si ARCA resta o no las NC en su panel queda para comprobar en la prueba (GUIA-PRUEBAS §9).
