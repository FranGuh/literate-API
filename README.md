# Portfolio API

API RESTful **local-first**, profesional y endurecida en seguridad, que sirve el
backend de un portafolio personal de desarrollador: proyectos, las tecnologías
que los etiquetan, comentarios anidados, *likes* e imágenes — todo detrás de
autenticación JWT y con un registro de auditoría del lado de la base de datos que
deja trazada cada modificación (quién cambió qué y desde dónde).

No es un CRUD básico: cada capa carga una postura deliberada de seguridad,
resiliencia y correctitud, y **cada decisión está documentada en un ADR y
defendida por un test**. Para el *por qué* de cada decisión, empezá por el
[panorama del sistema (ADR-000)](docs/adr/ADR-000-system-overview-and-rationale.md).

> **Migración a local-first.** Este proyecto se migró de la nube a una
> arquitectura local-first: **AWS S3 y Supabase fueron eliminados**; el
> almacenamiento de archivos y la base de datos ahora son locales. Sharp se
> conservó —sigue optimizando imágenes a WebP— pero escribe a disco local en
> lugar de a S3.

## ✨ Características

- **Autenticación y autorización.** JWT (24 h) con contraseñas hasheadas con
  bcrypt. Cada endpoint protegido verifica no solo la identidad sino la
  **propiedad del recurso**: la autorización vive en SQL
  (`WHERE id = $1 AND usuario_id = $2`), de modo que un `404` y un `403` son
  indistinguibles para quien llama y no se puede enumerar la pertenencia.
- **Auditoría del lado de la base de datos.** Un trigger de PostgreSQL
  (`record_audit()`) registra cada `INSERT`/`UPDATE`/`DELETE` sobre las tablas de
  negocio —la tabla `usuarios` se excluye a propósito, para evitar una dependencia
  circular en el registro— con el usuario y la IP que lo originó, usando GUCs
  *transaction-local* para que la identidad del actor no se filtre entre
  conexiones del pool. Es *trigger-enforced*; la tabla `audit_log` no es
  *append-only* (ver [ADR-001](docs/adr/ADR-001-audit-context-guc-leak.md)).
- **Idempotencia.** Las mutaciones `POST`/`PATCH` aceptan un header
  `Idempotency-Key`: la primera ejecución reserva la key con un
  `INSERT ... ON CONFLICT` en la base de datos (no en memoria de aplicación), y un
  reintento con la misma key **reproduce la respuesta 2xx cacheada en vez de
  reejecutar** (*at-most-once* para respuestas exitosas; una respuesta no-2xx o
  abortada libera la key para poder reintentar). La reserva es segura ante
  concurrencia y múltiples procesos.
- **Optimización de imágenes en local.** Multer (almacenamiento en memoria) →
  Sharp (`resize 1200×1200`, WebP q80) → disco local
  (`uploads/proyectos/{projectId}/...`), detrás de una interfaz `Store`
  intercambiable (un adaptador S3 podría reintroducirse sin tocar los
  controladores).
- **Contrato de validación.** Esquemas Zod por grupo de rutas; la salida parseada
  y acotada se usa de verdad, con un tope de cuerpo JSON de `64kb`.
- **Resiliencia.** Pool de Postgres con timeouts acotados, `503 + Retry-After`
  ante base de datos inalcanzable, apagado *graceful* (drena las peticiones en
  curso en ≤ 10 s) y redes de seguridad a nivel de proceso.
- **Observabilidad.** Logging estructurado (pino) con un `req.id` de correlación
  por petición y redacción de cabeceras sensibles.
- **Caché en memoria** del catálogo de tecnologías (se invalida en cada
  escritura; pensada para el target single-process local).

## 🛠️ Stack tecnológico

| Componente | Tecnología |
| --- | --- |
| Runtime | Node.js `>=20`, npm `>=10` |
| Framework HTTP | Express `^5.1` |
| Base de datos | PostgreSQL local vía `pg` (`DB_URL`) |
| Auth | `jsonwebtoken`, `bcryptjs` |
| Validación | `zod` |
| Imágenes | `multer` (memoria) + `sharp` → WebP a disco local |
| Seguridad | `helmet`, `cors`, `express-rate-limit` |
| Logging | `pino` + `pino-http` |
| Tests | `jest`, `supertest` (todas las fronteras mockeadas) |

> **Eliminados en la migración:** `@aws-sdk/*`, `multer-s3`, `@supabase/*` y
> SendGrid ya no están en `package.json`.

## 🚀 Cómo empezar

### Prerrequisitos

- Node.js `>=20` y npm `>=10`
- Una instancia local de **PostgreSQL** accesible vía `DB_URL`

### Instalación

1. Cloná el repositorio e instalá las dependencias:

   ```bash
   git clone https://github.com/FranGuh/literate-API.git
   cd literate-API
   npm install
   ```

2. Creá el esquema de la base de datos. El script crea las extensiones, tablas,
   restricciones, índices y los triggers de auditoría desde cero:

   ```bash
   psql "<tu-DB_URL>" -f database/script.sql
   ```

3. Configurá las variables de entorno. Creá un archivo `.env` en la raíz del
   proyecto con las siguientes variables:

   | Variable | Requerida | Default | Descripción |
   | --- | --- | --- | --- |
   | `DB_URL` | **sí** | — | Cadena de conexión a PostgreSQL |
   | `JWT_SECRET` | **sí** | — | Secreto para firmar los JWT (mínimo **16** caracteres; el arranque falla si falta o es demasiado corto) |
   | `PORT` | no | `4000` | Puerto HTTP |
   | `ALLOWED_ORIGINS` | no | `http://localhost:3000` | Orígenes permitidos por CORS (separados por coma) |
   | `TRUST_PROXY` | no | `false` | Confianza en proxy (conteo de saltos, o IPs/subredes exactas). Por defecto **no confía en ningún proxy** |
   | `LOG_LEVEL` | no | `info` | Nivel de log de pino |

4. Levantá el servidor:

   ```bash
   npm start
   ```

   La API queda escuchando en `http://localhost:4000` (o el `PORT` definido). La
   **documentación interactiva de endpoints** se sirve en la raíz:
   `http://localhost:4000/`.

### Tests

La suite está **completamente mockeada** (`pg`, `jsonwebtoken` y HTTP): **no
requiere una base de datos real ni credenciales** para correr.

```bash
npm test
```

> **160 tests / 14 suites, todo verde, cero conexiones reales a la base de
> datos.** Cada decisión de endurecimiento ships con un test de regresión que la
> defiende.

### Otros scripts

- `npm run lint` / `npm run lint:fix` — ESLint
- `npm run format` — Prettier
- `npm run audit:ci` — gate de auditoría de dependencias de producción (`high+`)
- `npm run cleanup:idempotency` — limpieza externa de keys de idempotencia
  expiradas (para un scheduler cron/pg_cron; el servidor ya barre cada hora por
  dentro)

## 📖 Endpoints

Las lecturas (`GET`) son **públicas**; toda mutación es **protegida** (JWT +
propiedad por recurso). Las mutaciones `POST`/`PATCH` honran un header opcional
`Idempotency-Key`: un reintento con la misma key reproduce la respuesta 2xx ya
cacheada en vez de reejecutar.

### Auth — `/api/auth`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `POST` | `/register` | Público | Sí |
| `POST` | `/login` | Público | No (intencional: siempre emite un token fresco; con limitador de fuerza bruta por cuenta) |

### Proyectos — `/api/proyectos`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `GET` | `/` | Público | — |
| `GET` | `/:id` | Público | — |
| `POST` | `/` | Protegido | Sí |
| `PATCH` | `/:id` | Protegido | Sí |
| `DELETE` | `/:id` | Protegido | No |
| `POST` | `/:proyectoId/like` | Protegido | Sí |
| `POST` | `/:proyectoId/tecnologia` | Protegido | Sí |
| `POST` | `/:proyectoId/tecnologias` (asociación en lote) | Protegido | Sí |
| `DELETE` | `/:proyectoId/tecnologias/:tecnologiaId` | Protegido | No |

### Comentarios — `/api/comentarios`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `GET` | `/proyecto/:id` | Público | — |
| `POST` | `/` | Protegido | Sí |
| `PATCH` | `/:id` | Protegido | Sí |
| `DELETE` | `/:id` | Protegido | No |
| `POST` | `/:id/like` | Protegido | Sí |

### Tecnologías — `/api/tecnologias`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `GET` | `/` | Público (cacheado) | — |
| `POST` | `/` | Protegido | Sí |
| `PATCH` | `/:id` | Protegido | Sí |
| `DELETE` | `/:id` | Protegido | No |

> Las escrituras de tecnologías **no** llevan verificación de propiedad por
> usuario: es un catálogo global compartido que cualquier usuario autenticado
> puede editar.

### Imágenes — `/api/imagenes`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `GET` | `/:filename` | Público | — |
| `PATCH` | `/:id` | Protegido | Sí |
| `DELETE` | `/:id` | Protegido | No |

### Upload — `/api/upload`

| Método | Ruta | Acceso | Idempotente |
| --- | --- | --- | --- |
| `POST` | `/image/:projectId` (campo `image`) | Protegido | Sí |

## 🏛️ Arquitectura y decisiones (ADRs)

El *por qué* de cada decisión —y las alternativas que se descartaron— vive en
Architecture Decision Records, pensados como material de estudio. **Empezá por el
panorama del sistema entero y después leé por temas:**

- **[ADR-000 — System Overview and Rationale](docs/adr/ADR-000-system-overview-and-rationale.md)** ← empezá acá
- **Índice completo y guía de estudio:** [`docs/adr/README.md`](docs/adr/README.md)
- **Narrativa de la pasada de endurecimiento** (con las alternativas descartadas):
  [`HARDENING.md`](HARDENING.md)

| # | ADR | Área |
| --- | --- | --- |
| 001 | [Audit context GUC transaction-local](docs/adr/ADR-001-audit-context-guc-leak.md) | Integridad / auditoría |
| 002 | [Idempotencia: reserva atómica antes de ejecutar](docs/adr/ADR-002-idempotency-concurrency.md) | Idempotencia / correctitud |
| 003 | [Política de caché y expiración (TTL) de idempotencia](docs/adr/ADR-003-idempotency-caching-policy.md) | Idempotencia / TTL |
| 004 | [BD inalcanzable → `503` retriable](docs/adr/ADR-004-db-unreachable-503.md) | Errores / disponibilidad |
| 005 | [Remediación de dependencias (`npm audit fix` en rango)](docs/adr/ADR-005-dependency-remediation.md) | Supply chain |
| 006 | [`trust proxy` en false + throttle de login por cuenta](docs/adr/ADR-006-trust-proxy-and-brute-force.md) | Auth / rate limiting |
| 007 | [Estrategia de tests y baseline honesto de cobertura](docs/adr/ADR-007-test-strategy.md) | Testing / TDD |
| 008 | [Redacción de logs y nivel por clase de error](docs/adr/ADR-008-log-redaction-and-levels.md) | Observabilidad |
| 009 | [Resiliencia del pool y redes de seguridad de proceso](docs/adr/ADR-009-pool-resilience-process-safety.md) | Resiliencia |
| 010 | [Contrato de validación y acotación de la superficie DoS](docs/adr/ADR-010-validation-contract.md) | Validación |

## 🛡️ Consideraciones de seguridad

- **No confiar en el cliente.** Toda la lógica de autorización (¿es el usuario el
  dueño del recurso?) se resuelve en el backend, en SQL.
- **Defaults *fail-safe* para el proxy.** `trust proxy` arranca en `false`: un
  cliente directo no puede falsificar `X-Forwarded-For` para rotar `req.ip` y
  esquivar los limitadores keyed por IP (ver
  [ADR-006](docs/adr/ADR-006-trust-proxy-and-brute-force.md)).
- **Defensa de fuerza bruta por cuenta.** El login tiene un throttle keyed por
  `(email + ip)` que se resetea ante un login exitoso.
- **Superficie de entrada acotada.** Validación Zod con límites en cada esquema y
  un tope de cuerpo JSON de `64kb` (ver
  [ADR-010](docs/adr/ADR-010-validation-contract.md)).
- **Secretos fuera de los logs.** Las cabeceras `Authorization`, `Cookie`,
  `X-Idempotency-Key` y `X-API-Key` se redactan de forma centralizada en el
  logger. Es un *denylist*, no un *allowlist* (limitación conocida — ver
  [ADR-008](docs/adr/ADR-008-log-redaction-and-levels.md)).
- **Gestión de secretos.** Todas las credenciales se manejan por variables de
  entorno; el archivo `.env` está fuera de control de versiones y nunca se
  expone en el código fuente.

## 👤 Autor

**FranGuh** — [@FranGuh](https://github.com/FranGuh)
