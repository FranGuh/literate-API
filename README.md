Portfolio API
Una API RESTful robusta y segura, diseñada desde cero para servir como el backend de un portafolio personal. Este proyecto no es solo un CRUD básico; es una implementación completa de las mejores prácticas de la industria en seguridad, rendimiento y escalabilidad.

✨ Características Principales
Esta API fue construida con un enfoque en la calidad y la robustez, implementando funcionalidades de nivel profesional:

Autenticación y Autorización: Flujo completo de autenticación basado en tokens JWT. Las contraseñas se hashean de forma segura con bcrypt, y los endpoints protegidos verifican no solo quién es el usuario (autenticación), sino también si es el dueño del recurso (autorización).

Gestión Avanzada de Imágenes:

Subida a la Nube: Las imágenes se suben directamente a un bucket de AWS S3, desacoplando el almacenamiento de archivos del servidor de la API.

Optimización Automática: Antes de la subida, cada imagen es procesada con Sharp para redimensionarla, convertirla al formato moderno .webp y comprimirla, asegurando un rendimiento óptimo en el frontend.

Integridad y Auditoría de la Base de Datos:

Restricciones a Nivel de BD: Se utilizan UNIQUE constraints para prevenir datos duplicados (ej. tecnologías o relaciones), garantizando la integridad de los datos en la fuente de verdad.

Registro de Auditoría (Audit Log): Un sistema de Triggers de PostgreSQL registra automáticamente cada INSERT, UPDATE y DELETE en una tabla de auditoría, incluyendo qué usuario y desde qué IP se realizó la acción.

Rendimiento Optimizado:

Caching en Memoria: Los endpoints de lectura frecuente (como obtener todas las tecnologías) implementan una estrategia de caché en memoria para reducir drásticamente las consultas a la base de datos.

Operaciones en Lote: Los endpoints para asociar múltiples recursos (como tecnologías a un proyecto) utilizan transacciones de base de datos para asegurar operaciones "todo o nada", garantizando la consistencia y eficiencia.

Suite de Pruebas Automatizadas: Cobertura de pruebas completa para los endpoints críticos usando Jest y Supertest, asegurando la fiabilidad y facilitando el mantenimiento a largo plazo.

Seguridad Proactiva: Diseñada pensando en la seguridad, incluyendo la protección contra ataques de "Denial of Wallet" mediante la estrategia de usar un CDN como Cloudflare frente a S3.

🛠️ Stack Tecnológico
Componente

Tecnología/Servicio

Backend

Node.js, Express.js

Base de Datos

PostgreSQL (alojada en Supabase)

Almacenamiento

AWS S3

Seguridad

JWT (jsonwebtoken), bcrypt.js

Procesamiento

Sharp (para imágenes), Multer (para subidas)

Pruebas

Jest, Supertest

Despliegue

Diseñado para plataformas PaaS como Render o Vercel

🚀 Cómo Empezar
Sigue estos pasos para levantar el proyecto en tu entorno local.

Prerrequisitos
Node.js (v18 o superior)

Una cuenta en Supabase para la base de datos PostgreSQL.

Una cuenta en AWS con un bucket S3 y credenciales IAM.

(Opcional) Una cuenta en SendGrid para el envío de correos.

Instalación
Clona el repositorio:

git clone [https://github.com/TU_USUARIO/TU_REPOSITORIO.git](https://github.com/TU_USUARIO/TU_REPOSITORIO.git)
cd TU_REPOSITORIO

Instala las dependencias:

npm install

Configura las variables de entorno:

Copia el archivo .env.example y renómbralo a .env.

Rellena todas las variables con tus propias credenciales (URL de Supabase, claves de AWS, etc.).

Ejecuta el servidor de desarrollo:

npm start

La API estará corriendo en http://localhost:4000 (o el puerto que hayas definido).

Ejecuta las pruebas:

Asegúrate de haber creado una base de datos de prueba separada y de haber rellenado el archivo .env.test.

Corre el siguiente comando:

npm test

📖 Documentación de la API
La documentación completa de los endpoints, incluyendo ejemplos de peticiones y respuestas, está disponible en la raíz del proyecto. Una vez que el servidor esté corriendo, puedes acceder a ella en:

http://localhost:4000/

🛡️ Consideraciones de Seguridad
La seguridad fue una prioridad en el diseño de esta API.

No Confiar en el Cliente: Toda la lógica de autorización (verificar si un usuario es dueño de un recurso) se realiza en el backend.

Integridad de Datos: El uso de UNIQUE constraints y transacciones en la base de datos previene estados de datos corruptos o inconsistentes.

Auditoría: Cada acción que modifica datos queda registrada, permitiendo una trazabilidad completa de los cambios.

Gestión de Secretos: Todas las claves y credenciales se gestionan a través de variables de entorno y nunca se exponen en el código fuente.

Autor
FranGuh

GitHub: @FranGuh