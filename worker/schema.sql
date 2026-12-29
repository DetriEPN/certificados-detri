CREATE TABLE IF NOT EXISTS charlas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo TEXT NOT NULL,
  fecha TEXT NOT NULL,
  duracion_horas INTEGER NOT NULL,
  creada_en TEXT NOT NULL DEFAULT (datetime('now')),
  hora_inicio TEXT,
  inicio_utc TEXT,
  lugar TEXT,
  ponente TEXT,
  token_registro TEXT,
  fecha_emision TEXT,
  respaldo_en TEXT,
  UNIQUE (titulo, fecha)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_charlas_token ON charlas(token_registro);

CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  correo TEXT NOT NULL UNIQUE,
  nombres TEXT NOT NULL,
  apellidos TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inscripciones (
  charla_id INTEGER NOT NULL REFERENCES charlas(id) ON DELETE CASCADE,
  persona_id INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  asistio INTEGER NOT NULL DEFAULT 0,
  estado_envio TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado_envio IN ('pendiente', 'enviado', 'error')),
  enviado_en TEXT,
  ultimo_error TEXT,
  entidad TEXT,
  semestre TEXT,
  interes TEXT,
  origen TEXT NOT NULL DEFAULT 'excel',
  registrado_en TEXT,
  PRIMARY KEY (charla_id, persona_id)
);

CREATE INDEX IF NOT EXISTS idx_inscripciones_persona ON inscripciones(persona_id);
