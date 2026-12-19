// Abre la base SQLite (node:sqlite, sin módulo nativo). Si es nueva crea el esquema;
// si es de una versión anterior, aplica las migraciones que le falten.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const SCHEMA = new URL('../schema.sql', import.meta.url);

// MIGRACIONES[i] lleva una base de la versión i+1 a la i+2. schema.sql siempre
// está en la última versión: una migración nueva va acá Y en schema.sql.
const MIGRACIONES = [
  // 1 → 2: saldo final y cambio de moneda en ambas monedas (propietarios que liquidan en USD).
  `ALTER TABLE liquidacion RENAME COLUMN saldo_final TO saldo_final_ars;
   ALTER TABLE liquidacion ADD COLUMN saldo_final_usd INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE liquidacion ADD COLUMN conversion_usd INTEGER NOT NULL DEFAULT 0;`,
  // 2 → 3: el saldo de una cuenta también suma los pagos de Stays de sus medios de pago.
  `DROP VIEW IF EXISTS v_saldo_cuenta;
-- El saldo arranca en la fecha del "Saldo inicial" de la cuenta (saldo_desde), si tiene:
-- lo cobrado o movido antes ya está incluido en ese saldo. Sin saldo inicial suma todo.
CREATE VIEW v_saldo_cuenta AS
SELECT c.id AS cuenta_id, c.nombre, c.moneda, c.activo, d.desde AS saldo_desde,
       -- Movimientos cargados en la app (gastos, transferencias, saldo inicial...)
       COALESCE((SELECT SUM(CASE c.moneda WHEN 'ARS' THEN m.importe_ars ELSE m.importe_usd END)
                 FROM movimiento m WHERE m.cuenta_id = c.id AND m.estado = 'vigente'
                   AND (d.desde IS NULL OR m.fecha >= d.desde)), 0)
       -- + lo que entró por los medios de pago de Stays asociados a la cuenta (neto de comisión)
     + COALESCE((SELECT SUM(CASE p.tipo WHEN 'debit' THEN -p.importe ELSE p.importe - COALESCE(p.comision, 0) END)
                 FROM pago p JOIN medio_pago mp ON mp.id = p.medio_pago_id
                 WHERE mp.cuenta_id = c.id AND mp.moneda = c.moneda AND p.estado = 'completed'
                   AND (d.desde IS NULL OR p.fecha_pago IS NULL OR p.fecha_pago >= d.desde)), 0) AS saldo
FROM cuenta c
LEFT JOIN (SELECT cuenta_id, MIN(fecha) AS desde FROM movimiento
           WHERE tipo = 'saldo_inicial' AND estado = 'vigente' AND cuenta_id IS NOT NULL
           GROUP BY cuenta_id) d ON d.cuenta_id = c.id;`,
  // 3 → 4: terminales de la red (fase 5d).
  `CREATE TABLE terminal (
      id          INTEGER PRIMARY KEY,
      nombre      TEXT    NOT NULL,
      token_hash  TEXT    NOT NULL UNIQUE,
      creada_en   TEXT    NOT NULL,
      revocada_en TEXT
  ) STRICT;`,
  // 4 → 5: fotos de cada depto, traídas de Stays.
  `ALTER TABLE depto ADD COLUMN fotos TEXT CHECK (fotos IS NULL OR json_valid(fotos));`,
  // 5 → 6: propietario vinculado con su par de Stays.
  `ALTER TABLE propietario ADD COLUMN stays_owner_id TEXT;
   CREATE UNIQUE INDEX uq_propietario_stays ON propietario(stays_owner_id);`,
  // 6 → 7: reservas canceladas, horarios y desglose de precio de Stays.
  `ALTER TABLE reserva ADD COLUMN cancelada INTEGER NOT NULL DEFAULT 0 CHECK (cancelada IN (0,1));
   ALTER TABLE reserva ADD COLUMN hora_llegada TEXT;
   ALTER TABLE reserva ADD COLUMN hora_salida TEXT;
   ALTER TABLE reserva ADD COLUMN desglose_json TEXT CHECK (desglose_json IS NULL OR json_valid(desglose_json));`,
  // 7 → 8: dueño del depto al cerrar cada liquidación (historial por propietario).
  `ALTER TABLE liquidacion ADD COLUMN propietario_id INTEGER REFERENCES propietario(id);
   UPDATE liquidacion SET propietario_id = (SELECT propietario_id FROM depto WHERE depto.id = liquidacion.depto_id);
   CREATE INDEX ix_liq_propietario ON liquidacion(propietario_id);`,
  // 8 → 9: día de la cotización traída de la API (provisoria si es anterior al cierre).
  `ALTER TABLE periodo ADD COLUMN usd_cotizacion_fecha TEXT
     CHECK (usd_cotizacion_fecha IS NULL OR date(usd_cotizacion_fecha) IS usd_cotizacion_fecha);`,
  // 9 → 10: facturación ARCA (plan 031): datos fiscales del propietario, emisores y comprobantes.
  `ALTER TABLE propietario ADD COLUMN fiscal_razon_social TEXT;
   ALTER TABLE propietario ADD COLUMN fiscal_doc_tipo INTEGER CHECK (fiscal_doc_tipo IN (80, 96));
   ALTER TABLE propietario ADD COLUMN fiscal_doc_nro TEXT;
   ALTER TABLE propietario ADD COLUMN fiscal_condicion_iva TEXT CHECK (fiscal_condicion_iva IN ('responsable_inscripto','monotributista','exento','consumidor_final'));
   ALTER TABLE propietario ADD COLUMN fiscal_domicilio TEXT;
   CREATE TABLE emisor (
       id                 INTEGER PRIMARY KEY,
       nombre             TEXT    NOT NULL,
       razon_social       TEXT    NOT NULL,
       cuit               TEXT    NOT NULL UNIQUE CHECK (length(cuit) = 11 AND cuit NOT GLOB '*[^0-9]*'),
       condicion_iva      TEXT    NOT NULL CHECK (condicion_iva IN ('monotributista','responsable_inscripto','exento')),
       punto_venta        INTEGER NOT NULL CHECK (punto_venta BETWEEN 1 AND 99999),
       domicilio          TEXT,
       ingresos_brutos    TEXT,
       inicio_actividades TEXT    CHECK (inicio_actividades IS NULL OR date(inicio_actividades) IS inicio_actividades),
       ambiente           TEXT    NOT NULL DEFAULT 'homologacion' CHECK (ambiente IN ('homologacion','produccion')),
       cert_pem           TEXT,
       activo             INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
   ) STRICT;
   CREATE TABLE comprobante (
       id               INTEGER PRIMARY KEY,
       periodo_id       INTEGER NOT NULL REFERENCES periodo(id),
       depto_id         INTEGER NOT NULL REFERENCES depto(id),
       propietario_id   INTEGER NOT NULL REFERENCES propietario(id),
       movimiento_id    INTEGER NOT NULL REFERENCES movimiento(id),
       emisor_id        INTEGER NOT NULL REFERENCES emisor(id),
       cbte_tipo        INTEGER NOT NULL CHECK (cbte_tipo IN (1, 3, 6, 8, 11, 13)),
       punto_venta      INTEGER NOT NULL,
       numero           INTEGER,
       cae              TEXT,
       cae_vencimiento  TEXT,
       fecha            TEXT    NOT NULL CHECK (date(fecha) IS fecha),
       serv_desde       TEXT    NOT NULL CHECK (date(serv_desde) IS serv_desde),
       serv_hasta       TEXT    NOT NULL CHECK (date(serv_hasta) IS serv_hasta),
       importe          INTEGER NOT NULL CHECK (importe > 0),
       receptor_json    TEXT    NOT NULL CHECK (json_valid(receptor_json)),
       estado           TEXT    NOT NULL CHECK (estado IN ('aprobado','rechazado')),
       ambiente         TEXT    NOT NULL CHECK (ambiente IN ('homologacion','produccion')),
       motivo           TEXT,
       observaciones    TEXT,
       request_json     TEXT,
       response_json    TEXT,
       asociado_id      INTEGER REFERENCES comprobante(id),
       creado_en        TEXT    NOT NULL,
       CONSTRAINT ck_comprobante_estado CHECK (
           (estado = 'aprobado'  AND numero IS NOT NULL AND cae IS NOT NULL AND cae_vencimiento IS NOT NULL) OR
           (estado = 'rechazado' AND numero IS NULL     AND cae IS NULL     AND cae_vencimiento IS NULL)),
       CONSTRAINT ck_comprobante_nc CHECK ((cbte_tipo IN (3, 8, 13)) = (asociado_id IS NOT NULL))
   ) STRICT;
   CREATE INDEX ix_cbte_periodo_depto ON comprobante(periodo_id, depto_id);
   CREATE INDEX ix_cbte_movimiento ON comprobante(movimiento_id);
   CREATE INDEX ix_cbte_asociado ON comprobante(asociado_id);
   CREATE UNIQUE INDEX uq_cbte_numero ON comprobante(emisor_id, ambiente, cbte_tipo, punto_venta, numero) WHERE numero IS NOT NULL;`,
  // 10 → 11: comprobantes emitidos en ARCA por cualquier medio, importados de Mis Comprobantes (plan 036).
  `CREATE TABLE comprobante_arca (
       id             INTEGER PRIMARY KEY,
       emisor_id      INTEGER NOT NULL REFERENCES emisor(id),
       fecha          TEXT    NOT NULL CHECK (date(fecha) IS fecha),
       cbte_tipo      INTEGER NOT NULL,                     -- código de ARCA (11 Factura C, 13 NC C...)
       punto_venta    INTEGER NOT NULL,
       numero         INTEGER NOT NULL,                     -- Número Desde
       numero_hasta   INTEGER NOT NULL,
       cae            TEXT,
       doc_tipo       INTEGER,                              -- 80 CUIT, 96 DNI, 99 consumidor final...
       doc_nro        TEXT,
       receptor       TEXT,
       importe        INTEGER NOT NULL,                     -- centavos ARS (Imp. Total)
       movimiento_id  INTEGER REFERENCES movimiento(id),    -- pago al que se vinculó a mano (factura hecha por fuera)
       importado_en   TEXT    NOT NULL,
       CONSTRAINT uq_cbte_arca UNIQUE (emisor_id, cbte_tipo, punto_venta, numero)
   ) STRICT;
   CREATE INDEX ix_cbte_arca_movimiento ON comprobante_arca(movimiento_id);`,
  // 11 → 12: fila de origen de los gastos varios importados, para no duplicarlos al reimportar (plan 038).
  `ALTER TABLE movimiento ADD COLUMN origen TEXT;
   CREATE UNIQUE INDEX uq_mov_origen ON movimiento(origen) WHERE origen IS NOT NULL;`,
  // 12 → 13: la moneda de la liquidación queda en el snapshot; antes se leía la del dueño de hoy.
  // Las que ya están: la moneda en la que quedó el saldo (la otra queda en 0 al convertir); si las dos dan 0, la del dueño.
  `ALTER TABLE liquidacion ADD COLUMN moneda TEXT NOT NULL DEFAULT 'ARS' CHECK (moneda IN ('ARS','USD'));
   UPDATE liquidacion SET moneda = CASE
     WHEN saldo_final_ars = 0 AND saldo_final_usd <> 0 THEN 'USD'
     WHEN saldo_final_usd = 0 AND saldo_final_ars <> 0 THEN 'ARS'
     ELSE COALESCE((SELECT pr.moneda_liquidacion FROM propietario pr
       WHERE pr.id = COALESCE(liquidacion.propietario_id, (SELECT d.propietario_id FROM depto d WHERE d.id = liquidacion.depto_id))), 'ARS') END;`,
  // 13 → 14: si la cotización de la API es provisoria se guarda aparte. Antes salía de la fecha, y una tomada el mismo
  // día del cierre (o después, si faltaba el histórico) pasaba por definitiva.
  `ALTER TABLE periodo ADD COLUMN usd_cotizacion_provisoria INTEGER NOT NULL DEFAULT 0 CHECK (usd_cotizacion_provisoria IN (0,1));
   UPDATE periodo SET usd_cotizacion_provisoria = 1
     WHERE usd_cotizacion_fuente = 'api' AND usd_cotizacion_fecha IS NOT date(fecha_cierre_reservas, '-1 day');`,
  // 14 → 15: la identidad de un gasto importado deja afuera el depto y el monto (corregirlos en el Excel lo duplicaba):
  // "gastos:<mensaje>:<código>:<monto>:<n>" pasa a "gastos:<mensaje>:<n.º dentro del mensaje>" (en el orden en que entraron).
  `UPDATE movimiento SET origen = n.nuevo FROM (
     SELECT id, 'gastos:' || msg || ':' || row_number() OVER (PARTITION BY msg ORDER BY id) AS nuevo
     FROM (SELECT id, substr(origen, 8, instr(substr(origen, 8), ':') - 1) AS msg FROM movimiento WHERE origen LIKE 'gastos:%:%:%:%')) n
   WHERE movimiento.id = n.id;`,
  // 15 → 16: "traer mes" e importaciones quedan en la auditoría con la acción importacion (un CHECK no se altera: se rehace la tabla;
  // sin RENAME, que revalida las vistas).
  `CREATE TEMP TABLE auditoria_vieja AS SELECT * FROM auditoria;
   DROP TABLE auditoria;
   CREATE TABLE auditoria (
       id          INTEGER PRIMARY KEY,
       fecha       TEXT    NOT NULL,
       pc          TEXT    NOT NULL,
       tabla       TEXT    NOT NULL,
       registro_id INTEGER,
       accion      TEXT    NOT NULL CHECK (accion IN ('alta','modificacion','anulacion','cierre','reapertura','importacion')),
       antes_json  TEXT,
       despues_json TEXT
   ) STRICT;
   INSERT INTO auditoria SELECT * FROM auditoria_vieja;
   DROP TABLE auditoria_vieja;
   CREATE INDEX ix_auditoria_registro ON auditoria(tabla, registro_id);`,
  // 16 → 17: una liquidación se puede marcar como saldada por fuera del sistema (deudas iniciales ya resueltas).
  `ALTER TABLE liquidacion ADD COLUMN saldado_fuera TEXT CHECK (saldado_fuera IS NULL OR date(saldado_fuera) IS saldado_fuera);
   ALTER TABLE liquidacion ADD COLUMN saldado_fuera_nota TEXT;`,
  // 17 → 18: gastos ajenos guardados aparte de los movimientos (plan 047).
  `CREATE TABLE gasto_ajeno (
       id          INTEGER PRIMARY KEY,
       periodo_id  INTEGER NOT NULL,
       fecha       TEXT    NOT NULL CHECK (date(fecha) IS fecha),
       codigo      TEXT    NOT NULL CHECK (codigo IN ('CAY','LAU','CAY/LAU','CASEST','CASA')),
       descripcion TEXT,
       importe     INTEGER NOT NULL CHECK (importe > 0),   -- centavos: lo que se gastó
       estado      TEXT    NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente','anulado')),
       origen      TEXT    UNIQUE,                         -- fila del Excel (como movimiento.origen), NULL = cargado a mano
       creado_en   TEXT    NOT NULL,
       CONSTRAINT fk_ajeno_periodo FOREIGN KEY (periodo_id) REFERENCES periodo(id) ON DELETE RESTRICT ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_ajeno_periodo ON gasto_ajeno(periodo_id);
   CREATE TRIGGER tr_ajeno_periodo_cerrado_upd BEFORE UPDATE ON gasto_ajeno
   WHEN (SELECT estado FROM periodo WHERE id = OLD.periodo_id) = 'cerrado'
     OR (SELECT estado FROM periodo WHERE id = NEW.periodo_id) = 'cerrado'
   BEGIN
       SELECT RAISE(ABORT, 'periodo cerrado: reabrirlo para modificar gastos ajenos');
   END;`,
  // 18 → 19: ficha del depto (plan 049): notas, servicios con vencimiento, claves y contactos.
  `ALTER TABLE depto ADD COLUMN notas TEXT;
   CREATE TABLE depto_servicio (
       id           INTEGER PRIMARY KEY,
       depto_id     INTEGER NOT NULL,
       concepto_id  INTEGER NOT NULL,                -- EPE, API, TGI, Expensas...
       cuenta       TEXT,                            -- N° de cuenta, partida o cliente
       titular      TEXT,
       paga         TEXT    NOT NULL DEFAULT 'hornera' CHECK (paga IN ('hornera','propietario')),
       dia          INTEGER CHECK (dia BETWEEN 1 AND 31),
       cada_meses   INTEGER CHECK (cada_meses IN (1,2,3,4,6,12)),
       mes_desde    INTEGER CHECK (mes_desde BETWEEN 1 AND 12),
       nota         TEXT,
       CONSTRAINT ck_servicio_vence CHECK ((dia IS NULL) = (cada_meses IS NULL) AND (dia IS NULL) = (mes_desde IS NULL)),
       CONSTRAINT fk_servicio_depto FOREIGN KEY (depto_id) REFERENCES depto(id) ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT fk_servicio_concepto FOREIGN KEY (concepto_id) REFERENCES concepto(id) ON DELETE RESTRICT ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_servicio_depto ON depto_servicio(depto_id);
   CREATE INDEX ix_servicio_concepto ON depto_servicio(concepto_id);
   CREATE TABLE depto_clave (
       id        INTEGER PRIMARY KEY,
       depto_id  INTEGER NOT NULL,
       nombre    TEXT    NOT NULL,                   -- "Wifi 5G"
       usuario   TEXT,                               -- usuario o nombre de la red
       clave     TEXT,
       nota      TEXT,
       CONSTRAINT fk_clave_depto FOREIGN KEY (depto_id) REFERENCES depto(id) ON DELETE CASCADE ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_clave_depto ON depto_clave(depto_id);
   CREATE TABLE depto_contacto (
       id        INTEGER PRIMARY KEY,
       depto_id  INTEGER NOT NULL,
       nombre    TEXT    NOT NULL,
       rol       TEXT,                               -- portero, administración, plomero...
       telefono  TEXT,
       nota      TEXT,
       CONSTRAINT fk_contacto_depto FOREIGN KEY (depto_id) REFERENCES depto(id) ON DELETE CASCADE ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_contacto_depto ON depto_contacto(depto_id);`,
  // 19 → 20: limpieza (plan 057): tareas del Form y liquidaciones a la coordinadora.
  `-- Limpieza (plan 057): tareas importadas del Google Form "Horas Cargadas" y lo liquidado a la coordinadora.
   -- Control interno de la empresa: no tocan las liquidaciones de los deptos.
   CREATE TABLE tarea_limpieza (
       id           INTEGER PRIMARY KEY,
       fecha        TEXT    NOT NULL CHECK (date(fecha) IS fecha),
       depto_id     INTEGER REFERENCES depto(id) ON DELETE RESTRICT ON UPDATE CASCADE,  -- NULL = empresa (INT)
       operaria     TEXT    NOT NULL CHECK (operaria <> ''),
       tipo         TEXT    NOT NULL,                      -- Limpieza, Check-In, Check-Out, Cambio Blanqueria, Oficina...
       minutos      INTEGER NOT NULL CHECK (minutos >= 0), -- duración cargada, sin el plus
       fila_excel   INTEGER
   ) STRICT;
   CREATE INDEX ix_tarea_limpieza_fecha ON tarea_limpieza(fecha);
   
   -- Período liquidado: fechas libres, sin pisarse. Las reglas del plus se copian al crearlo.
   CREATE TABLE liquidacion_limpieza (
       id             INTEGER PRIMARY KEY,
       desde          TEXT    NOT NULL CHECK (date(desde) IS desde),
       hasta          TEXT    NOT NULL CHECK (date(hasta) IS hasta AND hasta >= desde),
       precio_hora    INTEGER NOT NULL CHECK (precio_hora > 0),        -- centavos
       plus_json      TEXT    NOT NULL CHECK (json_valid(plus_json)),  -- {"Check-Out":{"modo":"horas","valor":30},...}
       ajuste         INTEGER NOT NULL DEFAULT 0,                      -- centavos, con signo: suma al total, no a las chicas
       ajuste_nota    TEXT,
       movimiento_id  INTEGER REFERENCES movimiento(id) ON DELETE SET NULL ON UPDATE CASCADE, -- el pago (NULL = pendiente)
       creado_en      TEXT    NOT NULL
   ) STRICT;
   CREATE INDEX ix_liq_limpieza_mov ON liquidacion_limpieza(movimiento_id);
   CREATE TRIGGER tr_liq_limpieza_pisa_ins BEFORE INSERT ON liquidacion_limpieza
   WHEN EXISTS (SELECT 1 FROM liquidacion_limpieza WHERE desde <= NEW.hasta AND hasta >= NEW.desde)
   BEGIN
       SELECT RAISE(ABORT, 'el periodo se pisa con otro');
   END;
   CREATE TRIGGER tr_liq_limpieza_pisa_upd BEFORE UPDATE OF desde, hasta ON liquidacion_limpieza
   WHEN EXISTS (SELECT 1 FROM liquidacion_limpieza WHERE id <> NEW.id AND desde <= NEW.hasta AND hasta >= NEW.desde)
   BEGIN
       SELECT RAISE(ABORT, 'el periodo se pisa con otro');
   END;
   
   -- Foto por chica al pagar: lo pagado no cambia aunque después se reimporte el Excel.
   CREATE TABLE liquidacion_limpieza_operaria (
       liquidacion_limpieza_id INTEGER NOT NULL REFERENCES liquidacion_limpieza(id) ON DELETE CASCADE ON UPDATE CASCADE,
       operaria   TEXT    NOT NULL,
       tareas     INTEGER NOT NULL,
       minutos    INTEGER NOT NULL,   -- duración + plus en horas
       importe    INTEGER NOT NULL,   -- centavos
       PRIMARY KEY (liquidacion_limpieza_id, operaria)
   ) STRICT, WITHOUT ROWID;
   
   -- Anular el pago deja la liquidación pendiente otra vez (como tr_mov_anulado_libera_liq).
   CREATE TRIGGER tr_mov_anulado_libera_liq_limpieza AFTER UPDATE OF estado ON movimiento
   WHEN NEW.estado = 'anulado'
   BEGIN
       DELETE FROM liquidacion_limpieza_operaria
        WHERE liquidacion_limpieza_id IN (SELECT id FROM liquidacion_limpieza WHERE movimiento_id = NEW.id);
       UPDATE liquidacion_limpieza SET movimiento_id = NULL WHERE movimiento_id = NEW.id;
   END;`,
  // 20 → 21: conversaciones con el asistente de IA (plan 061).
  `-- Conversaciones con el asistente (plan 061), una lista por PC. mensajes_json es el historial tal cual se
   -- manda a la API (bloques completos, incluidos los de thinking): solo se agrega al final, nunca se edita.
   CREATE TABLE conversacion_ia (
       id             INTEGER PRIMARY KEY,
       pc             TEXT    NOT NULL,                 -- como auditoria.pc: la PC es el usuario
       titulo         TEXT    NOT NULL,                 -- primeras palabras de la primera pregunta
       mensajes_json  TEXT    NOT NULL CHECK (json_valid(mensajes_json)),
       creada_en      TEXT    NOT NULL,
       actualizada_en TEXT    NOT NULL
   ) STRICT;
   CREATE INDEX ix_conversacion_ia_pc ON conversacion_ia(pc, actualizada_en);
   
   -- Una fila por respuesta: qué modelo contestó y cuánto costó, para mostrarlo y comparar modelos.
   CREATE TABLE respuesta_ia (
       id                INTEGER PRIMARY KEY,
       conversacion_id   INTEGER NOT NULL REFERENCES conversacion_ia(id) ON DELETE CASCADE,
       modelo            TEXT    NOT NULL,               -- response.model (el que contestó de verdad)
       esfuerzo          TEXT    NOT NULL,
       tokens_entrada    INTEGER NOT NULL,               -- suma de las vueltas del bucle de herramientas
       tokens_cache      INTEGER NOT NULL,               -- cache_read_input_tokens
       tokens_salida     INTEGER NOT NULL,
       herramientas_json TEXT    NOT NULL CHECK (json_valid(herramientas_json)), -- [{nombre, entrada, filas}]
       creada_en         TEXT    NOT NULL
   ) STRICT;
   CREATE INDEX ix_respuesta_ia_conversacion ON respuesta_ia(conversacion_id);`,
  // 21 → 22: los sellos *_en y auditoria.fecha pasan a ISO 8601 con offset (server/sello.ts). Había tres formatos sin zona:
  // hora local 'AAAA-MM-DD HH:MM:SS' (casi todos), UTC con el mismo formato (Stays y la importación del Excel) y UTC con Z (asistente).
  // ponytail: offset fijo -03:00, el de Argentina (sin horario de verano), donde se escribió todo.
  `CREATE TEMP TABLE _cerrado AS SELECT id FROM periodo WHERE estado = 'cerrado';
   UPDATE periodo SET estado = 'abierto' WHERE id IN (SELECT id FROM _cerrado); -- los triggers no dejan tocar movimientos de un mes cerrado
   -- La importación del Excel escribió el mismo sello UTC en sus movimientos, liquidaciones, cierre y auditoría.
   CREATE TEMP TABLE _excel AS SELECT DISTINCT fecha FROM auditoria WHERE json_extract(despues_json, '$.importacion') = 'excel';
   ${[['movimiento', 'creado_en'], ['liquidacion', 'calculada_en'], ['periodo', 'cerrado_en'], ['auditoria', 'fecha']]
     .map(([t, c]) => `UPDATE ${t} SET ${c} = datetime(${c}, '-3 hours') WHERE ${c} IN (SELECT fecha FROM _excel);`).join('\n   ')}
   ${[['reserva', 'sincronizada_en'], ['sincronizacion', 'iniciada_en'], ['sincronizacion', 'terminada_en']]
     .map(([t, c]) => `UPDATE ${t} SET ${c} = datetime(${c}, '-3 hours') WHERE ${c} GLOB '????-??-?? ??:??:??';`).join('\n   ')}
   ${[['conversacion_ia', 'creada_en'], ['conversacion_ia', 'actualizada_en'], ['respuesta_ia', 'creada_en']]
     .map(([t, c]) => `UPDATE ${t} SET ${c} = datetime(${c}, '-3 hours') WHERE ${c} LIKE '%Z';`).join('\n   ')}
   ${[['periodo', 'cerrado_en'], ['reserva', 'sincronizada_en'], ['sincronizacion', 'iniciada_en'], ['sincronizacion', 'terminada_en'],
      ['movimiento', 'creado_en'], ['gasto_ajeno', 'creado_en'], ['liquidacion_limpieza', 'creado_en'], ['liquidacion', 'calculada_en'],
      ['comprobante', 'creado_en'], ['comprobante_arca', 'importado_en'], ['auditoria', 'fecha'], ['terminal', 'creada_en'],
      ['terminal', 'revocada_en'], ['conversacion_ia', 'creada_en'], ['conversacion_ia', 'actualizada_en'], ['respuesta_ia', 'creada_en']]
     .map(([t, c]) => `UPDATE ${t} SET ${c} = replace(${c}, ' ', 'T') || '-03:00' WHERE ${c} GLOB '????-??-?? ??:??:??';`).join('\n   ')}
   UPDATE periodo SET estado = 'cerrado' WHERE id IN (SELECT id FROM _cerrado);
   DROP TABLE _cerrado;
   DROP TABLE _excel;`,
  // 22 → 23: acciones del asistente (plan 068): marca "con IA" en la auditoría, propuestas y comprobantes adjuntos.
  `ALTER TABLE auditoria ADD COLUMN con_ia INTEGER NOT NULL DEFAULT 0 CHECK (con_ia IN (0,1));
   CREATE TABLE propuesta_ia (
       id              INTEGER PRIMARY KEY,
       conversacion_id INTEGER NOT NULL REFERENCES conversacion_ia(id) ON DELETE CASCADE,
       tipo            TEXT    NOT NULL CHECK (tipo IN ('movimiento','gasto_personal','ficha','mes')),
       accion          TEXT    NOT NULL,
       datos_json      TEXT    NOT NULL CHECK (json_valid(datos_json)),
       antes_json      TEXT    CHECK (antes_json IS NULL OR json_valid(antes_json)),
       estado          TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','confirmada','editada','descartada','fallida')),
       resultado       TEXT,
       creada_en       TEXT    NOT NULL,
       resuelta_en     TEXT
   ) STRICT;
   CREATE INDEX ix_propuesta_ia_conversacion ON propuesta_ia(conversacion_id);
   CREATE TABLE adjunto (
       id            INTEGER PRIMARY KEY,
       nombre        TEXT    NOT NULL,
       tipo          TEXT    NOT NULL CHECK (tipo IN ('image/jpeg','image/png','image/webp','application/pdf')),
       datos         BLOB    NOT NULL,
       bytes         INTEGER NOT NULL,
       movimiento_id INTEGER REFERENCES movimiento(id) ON DELETE SET NULL,
       creado_en     TEXT    NOT NULL
   ) STRICT;
   CREATE INDEX ix_adjunto_movimiento ON adjunto(movimiento_id);`,
  // 23 → 24: % de comisión estimada por medio de pago, para los pagos en que Stays no la informa.
  `ALTER TABLE medio_pago ADD COLUMN comision_pct REAL NOT NULL DEFAULT 0 CHECK (comision_pct BETWEEN 0 AND 1);
   DROP VIEW IF EXISTS v_pago_liquidable;
   CREATE VIEW v_pago_liquidable AS
   SELECT x.*, x.importe - x.comision_medio AS importe_neto
   FROM (
     SELECT p.*, mp.moneda,
            CASE WHEN mp.descuenta_comision = 0 THEN 0
                 WHEN COALESCE(p.comision, 0) <> 0 THEN p.comision
                 ELSE CAST(ROUND(p.importe * mp.comision_pct) AS INTEGER) END AS comision_medio,
            (mp.descuenta_comision = 1 AND COALESCE(p.comision, 0) = 0 AND mp.comision_pct > 0) AS comision_estimada,
            (mp.descuenta_comision = 1 AND COALESCE(p.comision, 0) = 0 AND mp.comision_pct = 0) AS falta_comision
     FROM pago p
     JOIN medio_pago mp ON mp.id = p.medio_pago_id
     WHERE p.tipo <> 'debit'
       AND p.estado <> 'pending'
       AND NOT (lower(COALESCE(p.descripcion, '')) LIKE 'res. fee%'
             OR lower(COALESCE(p.descripcion, '')) LIKE '%res. security deposit%')
   ) x;`,
  // 24 → 25: v0.57.0 creó pago_directo_revisado y se revirtió; el número queda ocupado para que una base que llegó a
  // esa versión no se saltee las migraciones que siguen.
  `DROP TABLE IF EXISTS pago_directo_revisado;`,
  // 25 → 26: resúmenes de tarjeta de crédito y sus consumos (control contra los gastos).
  `CREATE TABLE tarjeta_resumen (
       id           INTEGER PRIMARY KEY,
       tarjeta      TEXT    NOT NULL CHECK (tarjeta IN ('VISA','MASTERCARD')),
       numero       TEXT    NOT NULL,
       cierre       TEXT    NOT NULL CHECK (date(cierre) IS cierre),
       importado_en TEXT    NOT NULL,
       CONSTRAINT uq_tarjeta_resumen UNIQUE (tarjeta, numero)
   ) STRICT;
   CREATE TABLE consumo_tarjeta (
       id             INTEGER PRIMARY KEY,
       resumen_id     INTEGER NOT NULL,
       fecha          TEXT    NOT NULL CHECK (date(fecha) IS fecha),
       detalle        TEXT    NOT NULL,
       cuota          TEXT,
       comprobante    TEXT,
       titular        TEXT,
       importe_ars    INTEGER NOT NULL DEFAULT 0,
       importe_usd    INTEGER NOT NULL DEFAULT 0,
       movimiento_id  INTEGER,
       gasto_ajeno_id INTEGER,
       ignorado       TEXT,
       CONSTRAINT ck_consumo_importe CHECK (importe_ars <> 0 OR importe_usd <> 0),
       CONSTRAINT ck_consumo_un_destino CHECK ((movimiento_id IS NOT NULL) + (gasto_ajeno_id IS NOT NULL) + (ignorado IS NOT NULL) <= 1),
       CONSTRAINT fk_consumo_resumen FOREIGN KEY (resumen_id) REFERENCES tarjeta_resumen(id) ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT fk_consumo_mov FOREIGN KEY (movimiento_id) REFERENCES movimiento(id) ON DELETE RESTRICT ON UPDATE CASCADE,
       CONSTRAINT fk_consumo_ajeno FOREIGN KEY (gasto_ajeno_id) REFERENCES gasto_ajeno(id) ON DELETE RESTRICT ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_consumo_resumen ON consumo_tarjeta(resumen_id);
   CREATE INDEX ix_consumo_mov ON consumo_tarjeta(movimiento_id);
   CREATE INDEX ix_consumo_ajeno ON consumo_tarjeta(gasto_ajeno_id);`,
  // 26 → 27: mails mandados a los propietarios (plan 084).
  `CREATE TABLE envio_mail (
       id             INTEGER PRIMARY KEY,
       propietario_id INTEGER NOT NULL,
       mes            TEXT    NOT NULL CHECK (mes GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
       fecha          TEXT    NOT NULL,
       destinatarios  TEXT    NOT NULL,
       adjuntos       TEXT    NOT NULL,
       error          TEXT,
       CONSTRAINT fk_envio_mail_prop FOREIGN KEY (propietario_id) REFERENCES propietario(id) ON DELETE RESTRICT ON UPDATE CASCADE
   ) STRICT;
   CREATE INDEX ix_envio_mail_mes ON envio_mail(mes, propietario_id);`,
  // 27 → 28: estado del depto elegido a mano (Stays no lo pisa).
  `ALTER TABLE depto ADD COLUMN estado_manual INTEGER NOT NULL DEFAULT 0 CHECK (estado_manual IN (0, 1));`,
  // 28 → 29: el depto queda activo o inactivo (potencial, próximo, pausado y finalizado pasan a inactivo).
  // SQLite no cambia un CHECK: se rehace la tabla (abrirDb apaga las claves foráneas mientras migra).
  `CREATE TABLE depto_nueva (
       id                        INTEGER PRIMARY KEY,
       codigo                    TEXT    NOT NULL,
       nombre                    TEXT    NOT NULL,
       direccion                 TEXT,
       tipologia                 TEXT    CHECK (tipologia IN ('monoambiente','1 dormitorio','2 dormitorios','3 dormitorios')),
       estado                    TEXT    NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','inactivo')),
       propietario_id            INTEGER NOT NULL,
       comision_pct              REAL    NOT NULL DEFAULT 0.20 CHECK (comision_pct BETWEEN 0 AND 1),
       tipo_administracion       TEXT    NOT NULL DEFAULT 'integral',
       horas_limpieza_prom       REAL,
       tarifa_base_override      INTEGER,
       adicional_huesped_override INTEGER,
       cm_fee_usd_override       INTEGER,
       stays_listing_id          TEXT,
       id_alquiler_argentina     TEXT,
       id_booking                TEXT,
       id_alohar                 TEXT,
       fotos                     TEXT    CHECK (fotos IS NULL OR json_valid(fotos)),
       notas                     TEXT,
       estado_manual             INTEGER NOT NULL DEFAULT 0 CHECK (estado_manual IN (0, 1)),
       CONSTRAINT uq_depto_codigo UNIQUE (codigo),
       CONSTRAINT fk_depto_propietario FOREIGN KEY (propietario_id)
           REFERENCES propietario(id) ON DELETE RESTRICT ON UPDATE CASCADE
   ) STRICT;
   INSERT INTO depto_nueva(id, codigo, nombre, direccion, tipologia, estado, propietario_id, comision_pct, tipo_administracion,
     horas_limpieza_prom, tarifa_base_override, adicional_huesped_override, cm_fee_usd_override, stays_listing_id,
     id_alquiler_argentina, id_booking, id_alohar, fotos, notas, estado_manual)
   SELECT id, codigo, nombre, direccion, tipologia, IIF(estado = 'activo', 'activo', 'inactivo'), propietario_id, comision_pct,
     tipo_administracion, horas_limpieza_prom, tarifa_base_override, adicional_huesped_override, cm_fee_usd_override,
     stays_listing_id, id_alquiler_argentina, id_booking, id_alohar, fotos, notas, estado_manual FROM depto;
   DROP TABLE depto;
   PRAGMA legacy_alter_table = ON; -- renombra sin revalidar vistas y triggers: nada apunta a depto_nueva
   ALTER TABLE depto_nueva RENAME TO depto;
   PRAGMA legacy_alter_table = OFF;
   CREATE INDEX ix_depto_propietario ON depto(propietario_id);`,
  // Plan 088: bot de gastos por WhatsApp.
  `-- Bot de gastos por WhatsApp (plan 088). Solo cargan los contactos autorizados en la app.
   CREATE TABLE contacto_whatsapp (
       numero      TEXT    PRIMARY KEY,           -- wa_id de WhatsApp, p. ej. 5493410000000
       nombre      TEXT    NOT NULL,              -- nombre de perfil de WhatsApp, para reconocerlo
       estado      TEXT    NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','autorizado','bloqueado')),
       creado_en   TEXT    NOT NULL
   ) STRICT;
   -- Lo que llegó al bot y qué se hizo. Los gastos cargados llevan origen 'whatsapp:<wamid>:<n>'.
   CREATE TABLE mensaje_whatsapp (
       id          INTEGER PRIMARY KEY,
       wamid       TEXT    NOT NULL UNIQUE,       -- un mensaje no se procesa dos veces
       contacto    TEXT    NOT NULL REFERENCES contacto_whatsapp(numero),
       texto       TEXT,
       adjunto_id  INTEGER REFERENCES adjunto(id) ON DELETE SET NULL,
       estado      TEXT    NOT NULL CHECK (estado IN ('cargado','pregunta','rechazado','error','ignorado')),
       respuesta   TEXT,                          -- lo que contesta el bot
       respondido  INTEGER NOT NULL DEFAULT 0,    -- 1 cuando el Worker confirmó que la respuesta salió
       error       TEXT,
       costo_usd   REAL,
       recibido_en TEXT    NOT NULL,              -- cuándo lo mandó (no cuándo lo leyó Hornera)
       creado_en   TEXT    NOT NULL
   ) STRICT;
   CREATE INDEX ix_mensaje_whatsapp_contacto ON mensaje_whatsapp(contacto, creado_en);`,
  `ALTER TABLE concepto ADD COLUMN es_costo INTEGER NOT NULL DEFAULT 0 CHECK (es_costo IN (0,1));
   ALTER TABLE movimiento ADD COLUMN es_costo INTEGER NOT NULL DEFAULT 0 CHECK (es_costo IN (0,1));
   CREATE TRIGGER tr_mov_es_costo_ins AFTER INSERT ON movimiento BEGIN
       UPDATE movimiento SET es_costo = COALESCE((SELECT es_costo FROM concepto WHERE id = NEW.concepto_id), 0) WHERE id = NEW.id;
   END;
   CREATE TRIGGER tr_mov_es_costo_upd AFTER UPDATE OF concepto_id ON movimiento BEGIN
       UPDATE movimiento SET es_costo = COALESCE((SELECT es_costo FROM concepto WHERE id = NEW.concepto_id), 0) WHERE id = NEW.id;
   END;`,
  // 31 → 32: comprobantes N a N con los movimientos (plan 091). Los vínculos de hoy pasan con la fecha de subida.
  `CREATE TABLE adjunto_movimiento (
       adjunto_id    INTEGER NOT NULL REFERENCES adjunto(id) ON DELETE CASCADE,
       movimiento_id INTEGER NOT NULL REFERENCES movimiento(id) ON DELETE CASCADE,
       vinculado_en  TEXT    NOT NULL,
       PRIMARY KEY (adjunto_id, movimiento_id)
   ) STRICT, WITHOUT ROWID;
   INSERT INTO adjunto_movimiento(adjunto_id, movimiento_id, vinculado_en)
   SELECT id, movimiento_id, creado_en FROM adjunto WHERE movimiento_id IS NOT NULL;
   CREATE TABLE adjunto_nueva (
       id            INTEGER PRIMARY KEY,
       nombre        TEXT    NOT NULL,
       tipo          TEXT    NOT NULL CHECK (tipo IN ('image/jpeg','image/png','image/webp','application/pdf')),
       datos         BLOB    NOT NULL,
       bytes         INTEGER NOT NULL,
       creado_en     TEXT    NOT NULL
   ) STRICT;
   INSERT INTO adjunto_nueva(id, nombre, tipo, datos, bytes, creado_en) SELECT id, nombre, tipo, datos, bytes, creado_en FROM adjunto;
   DROP TABLE adjunto; -- ponytail: se rehace en vez de DROP COLUMN, que revalida todo el esquema (como 28 → 29)
   PRAGMA legacy_alter_table = ON;
   ALTER TABLE adjunto_nueva RENAME TO adjunto;
   PRAGMA legacy_alter_table = OFF;
   CREATE INDEX ix_adjunto_mov_movimiento ON adjunto_movimiento(movimiento_id);`,
  // 32 → 33: tope del monotributo por emisor (plan 093).
  `ALTER TABLE emisor ADD COLUMN tope INTEGER CHECK (tope IS NULL OR tope > 0);`,
  // 33 → 34: lo facturado según ARCA al cargar el tope (lo que la app no tiene).
  `ALTER TABLE emisor ADD COLUMN facturado_inicial INTEGER CHECK (facturado_inicial IS NULL OR facturado_inicial >= 0);
   ALTER TABLE emisor ADD COLUMN facturado_al TEXT CHECK ((facturado_al IS NULL) = (facturado_inicial IS NULL) AND (facturado_al IS NULL OR date(facturado_al) IS facturado_al));`,
  // 34 → 35: factura libre (plan 095): terceros y comprobantes sin pago (se rehace comprobante para sacar los NOT NULL).
  `CREATE TABLE tercero (
       id             INTEGER PRIMARY KEY,
       razon_social   TEXT    NOT NULL CHECK (trim(razon_social) <> ''),
       doc_tipo       INTEGER NOT NULL CHECK (doc_tipo IN (80, 96)),   -- CUIT o DNI
       doc_nro        TEXT    NOT NULL CHECK (doc_nro <> '' AND doc_nro NOT GLOB '*[^0-9]*'),
       condicion_iva  TEXT    NOT NULL,                                 -- las de CONDICIONES (propietarios.ts)
       domicilio      TEXT,
       creado_en      TEXT    NOT NULL,
       CONSTRAINT uq_tercero_doc UNIQUE (doc_tipo, doc_nro)
   ) STRICT;
   CREATE TABLE comprobante_nueva (
       id               INTEGER PRIMARY KEY,
       periodo_id       INTEGER REFERENCES periodo(id),
       depto_id         INTEGER REFERENCES depto(id),
       propietario_id   INTEGER REFERENCES propietario(id),
       tercero_id       INTEGER REFERENCES tercero(id),
       movimiento_id    INTEGER REFERENCES movimiento(id),   -- el pago que se factura (NULL = factura libre)
       emisor_id        INTEGER NOT NULL REFERENCES emisor(id),
       cbte_tipo        INTEGER NOT NULL CHECK (cbte_tipo IN (1, 3, 6, 8, 11, 13)),  -- Fac/NC A, B, C
       concepto         INTEGER NOT NULL DEFAULT 2 CHECK (concepto IN (1, 2)),       -- de ARCA: 1 productos, 2 servicios
       punto_venta      INTEGER NOT NULL,
       numero           INTEGER,                      -- NULL si ARCA rechazó: no consume numeración
       cae              TEXT,
       cae_vencimiento  TEXT,
       fecha            TEXT    NOT NULL CHECK (date(fecha) IS fecha),        -- CbteFch
       serv_desde       TEXT    CHECK (date(serv_desde) IS serv_desde),       -- NULL con productos
       serv_hasta       TEXT    CHECK (date(serv_hasta) IS serv_hasta),
       importe          INTEGER NOT NULL CHECK (importe > 0),               -- centavos ARS, total
       descripcion      TEXT,                                               -- de una factura libre: va al PDF, no a ARCA
       receptor_json    TEXT    NOT NULL CHECK (json_valid(receptor_json)), -- copia congelada al emitir
       estado           TEXT    NOT NULL CHECK (estado IN ('aprobado','rechazado')),
       ambiente         TEXT    NOT NULL CHECK (ambiente IN ('homologacion','produccion')),
       motivo           TEXT,                         -- por qué se rechazó
       observaciones    TEXT,                         -- Obs de ARCA (aprobado con salvedades)
       request_json     TEXT,                         -- sin <Auth>: el token no se guarda
       response_json    TEXT,
       asociado_id      INTEGER REFERENCES comprobante(id),  -- en una NC: la factura que anula
       creado_en        TEXT    NOT NULL,
       CONSTRAINT ck_comprobante_estado CHECK (
           (estado = 'aprobado'  AND numero IS NOT NULL AND cae IS NOT NULL AND cae_vencimiento IS NOT NULL) OR
           (estado = 'rechazado' AND numero IS NULL     AND cae IS NULL     AND cae_vencimiento IS NULL)),
       -- Una NC dice qué factura anula, y una factura no anula nada.
       CONSTRAINT ck_comprobante_nc CHECK ((cbte_tipo IN (3, 8, 13)) = (asociado_id IS NOT NULL)),
       -- Servicios lleva el período del servicio y productos no.
       CONSTRAINT ck_comprobante_servicio CHECK ((concepto = 2) = (serv_desde IS NOT NULL) AND (serv_desde IS NULL) = (serv_hasta IS NULL)),
       -- De un pago (con su mes, depto y propietario) o libre (sin ellos, a un propietario o a un tercero, con descripción).
       CONSTRAINT ck_comprobante_origen CHECK (
           (movimiento_id IS NOT NULL AND periodo_id IS NOT NULL AND depto_id IS NOT NULL AND propietario_id IS NOT NULL
               AND tercero_id IS NULL AND descripcion IS NULL AND concepto = 2) OR
           (movimiento_id IS NULL AND periodo_id IS NULL AND depto_id IS NULL
               AND (propietario_id IS NULL) <> (tercero_id IS NULL) AND descripcion IS NOT NULL AND trim(descripcion) <> ''))
   ) STRICT;
   INSERT INTO comprobante_nueva(id, periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta, numero, cae, cae_vencimiento, fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, motivo, observaciones, request_json, response_json, asociado_id, creado_en)
   SELECT id, periodo_id, depto_id, propietario_id, movimiento_id, emisor_id, cbte_tipo, punto_venta, numero, cae, cae_vencimiento, fecha, serv_desde, serv_hasta, importe, receptor_json, estado, ambiente, motivo, observaciones, request_json, response_json, asociado_id, creado_en FROM comprobante;
   DROP TABLE comprobante;
   PRAGMA legacy_alter_table = ON; -- renombra sin revalidar: la referencia de asociado_id ya dice comprobante
   ALTER TABLE comprobante_nueva RENAME TO comprobante;
   PRAGMA legacy_alter_table = OFF;
   CREATE INDEX ix_cbte_periodo_depto ON comprobante(periodo_id, depto_id);
   CREATE INDEX ix_cbte_movimiento ON comprobante(movimiento_id);
   CREATE INDEX ix_cbte_asociado ON comprobante(asociado_id);
   CREATE UNIQUE INDEX uq_cbte_numero ON comprobante(emisor_id, ambiente, cbte_tipo, punto_venta, numero) WHERE numero IS NOT NULL;`,
];
export const VERSION_ESQUEMA = MIGRACIONES.length + 1;

export function abrirDb(ruta: string): DatabaseSync {
  const db = new DatabaseSync(ruta);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version > VERSION_ESQUEMA) {
    throw new Error(`La base es de una versión más nueva del programa (esquema ${version}).`);
  }
  if (version < VERSION_ESQUEMA) {
    const cambios = version === 0 ? readFileSync(SCHEMA, 'utf8') : MIGRACIONES.slice(version - 1).join('\n');
    // Sin claves foráneas mientras migra (rehacer una tabla la borra); al final se controlan todas.
    db.exec('PRAGMA foreign_keys = OFF; BEGIN');
    try {
      db.exec(`${cambios}; PRAGMA user_version = ${VERSION_ESQUEMA};`);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('La migración dejó referencias rotas.');
      db.exec('COMMIT');
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK'); // la base queda como estaba
      db.close();
      throw e;
    } finally {
      if (db.isOpen) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return db;
}
