-- D1 del Worker de WhatsApp (plan 088). Aplicar con:
--   npx wrangler@4 d1 execute hornera-whatsapp --remote --file nube/whatsapp/schema.sql
-- Los mensajes esperan acá hasta que Hornera los marca hechos; después se borran.
CREATE TABLE IF NOT EXISTS mensaje (
    wamid       TEXT PRIMARY KEY,           -- id del mensaje en WhatsApp: Meta reintenta webhooks, esto los deduplica
    de          TEXT NOT NULL,              -- wa_id (número) de quien escribe
    nombre      TEXT,                       -- nombre de perfil de WhatsApp
    tipo        TEXT NOT NULL,              -- text | image | audio | ...
    texto       TEXT,                       -- text.body o image.caption
    media       BLOB,                       -- la foto, bajada al llegar (null si no hay o pesa más de 1,9 MB)
    media_tipo  TEXT,
    media_error TEXT,
    recibido    INTEGER NOT NULL,           -- timestamp de WhatsApp, en segundos
    avisado     INTEGER NOT NULL DEFAULT 0  -- ya se le contestó "Recibido…" por la demora
);
