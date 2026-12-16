# Laboratorio web SGRA: REST, reintentos y último cupo

Demo autónoma para la exposición de Khriz. Datos ficticios; sin conexión al SGRA institucional. Node.js 18 o posterior, sin npm, paquetes externos ni base de datos. Puede usarse sin Internet después de disponer de Node.

## Iniciar

Desde la raíz del repositorio:

```powershell
node demos/khriz/web/demo-web.mjs
```

Abre **http://127.0.0.1:8084** en Chrome, Edge u otro navegador moderno. Mantén la terminal abierta. `Ctrl+C` cierra el servidor web y los dos nodos. Todos escuchan solo en `127.0.0.1`. Los puertos de los nodos se asignan automáticamente y aparecen junto con sus PID en la pantalla. Si 8084 está ocupado:

```powershell
$env:PORT = '8085'
node demos/khriz/web/demo-web.mjs
```

Abre entonces http://127.0.0.1:8085. Para volver al puerto predeterminado en esa terminal: `Remove-Item Env:PORT`.

## Qué muestra el inspector

- La petición enviada por el navegador mediante `fetch`: método, ruta, cabeceras relevantes y JSON.
- Un comando equivalente para PowerShell con `curl.exe`. El botón Copiar copia las tres líneas. El comando escribe/reemplaza `sgra-peticion.json` en la carpeta actual, con UTF-8 sin BOM, y lo envía. Se usa archivo para evitar diferencias de escapado entre PowerShell 5 y 7.
- Código HTTP, cuerpo JSON y duración observada por el navegador. El caso de pérdida no recibe respuesta HTTP y muestra el resultado como desconocido.
- Eventos reales del servidor y de ambos procesos. La web los consulta cada 650 ms y conserva los últimos 200. También se imprimen en la terminal del servidor.

El comando equivalente no se ejecuta en una terminal al pulsar un botón de la web. Para ejecutarlo realmente, cópialo a PowerShell; producirá otra petición. Conserva la clave al repetir una misma operación y utiliza una nueva para una operación distinta.

## Guion de práctica paso a paso

### Registro REST

1. Pulsa **Restablecer todo** y entra en **REST y reintentos**.
2. Deja los datos precargados y pulsa **Registrar solicitud**.
3. Señala `POST /api/student/requests`, el JSON y `201 Created` con `requestId: 1`.
4. Muestra la fila **Pendiente**. Explica: «El estudiante pidió refuerzo; todavía no tiene una sesión ni un cupo confirmado».
5. Pulsa **Enviar sin motivo**. Se recibe `400`, aparece el error `reason` y sigue habiendo una sola fila. El botón omite el motivo de la petición sin borrar el texto del formulario.

La validación se comparte con el prototipo original: identificador positivo, tipo individual 1, motivo de al menos diez caracteres y disponibilidad no vacía.

### Respuesta perdida sin idempotencia

1. Pulsa **Limpiar REST** y deja desactivada **Usar clave de idempotencia**.
2. Pulsa **Guardar y perder respuesta**. El servidor guarda la solicitud, pero retiene su respuesta; al segundo el cliente cancela su espera. El servidor cierra cualquier espera remanente a los 15 segundos.
3. La tabla de observación del servidor tiene una fila. El cliente de la operación muestra «Sin respuesta», porque desconoce el resultado. Observar la tabla es una herramienta del laboratorio, no una respuesta exitosa de la petición original.
4. Pulsa **Reintentar operación**: devuelve otro identificador y ahora hay dos filas.

La retención es un fallo inducido y explícito, no una partición entre nodos. No se cierra inmediatamente el socket: Chrome puede reenviar automáticamente una petición en ciertas conexiones reutilizadas, lo que dificultaría aislar el reintento manual.

### La misma pérdida con idempotencia

1. Pulsa **Limpiar REST**, activa **Usar clave de idempotencia** y observa la clave.
2. Pulsa **Guardar y perder respuesta**, y después **Reintentar operación**.
3. El reintento devuelve `requestId: 1`, con `Idempotency-Replayed: true`; queda una sola fila.
4. Explica: «El servidor relaciona una clave con su contenido y su resultado. El reintento conserva los tres».

El reintento utiliza una copia del JSON original aunque después cambies los campos. **Nueva operación** genera otra clave y borra la preparación del reintento. Registrar con una clave ya utilizada y un JSON diferente devuelve `409`; utiliza Nueva operación para cambiar de intención. Cambiar el interruptor de idempotencia también inicia una operación nueva.

Registro y clave se guardan sin esperas intermedias en el mismo proceso, con estudiante ficticio 1. Son atómicos dentro de este modelo en memoria, pero **no son duraderos**, no se comparten entre servidores y se pierden al reiniciar. Una integración real requeriría almacenamiento transaccional persistente y claves asociadas a la identidad autenticada.

### Dos nodos y el último cupo

1. Entra en **Nodos y último cupo** y pulsa **Liberar y reiniciar**.
2. Observa los PID diferentes: A y B son procesos independientes.
3. Pulsa **Competir por el cupo**. Se envían simultáneamente dos POST distintos: Ana por A y Luis por B.
4. Una petición recibe `201` y la otra `409`. Las dos duraciones aparecen debajo de los botones. El inspector corresponde a la última respuesta recibida.
5. Señala el estado del cupo en A y los eventos de delegación por HTTP de B a A.

A tiene la autoridad fija y adjudica sin `await` entre comprobar el cupo y asignarlo. B **no almacena una réplica del cupo** ni puede adjudicar por su cuenta. El ganador no es una garantía de orden del cliente; para practicar no importa cuál gane. Las solicitudes pendientes del primer ejercicio y los candidatos Ana/Luis de este ejercicio son escenarios separados: aquí no se implementa el flujo completo de programación docente.

### Partición: preservar la decisión única

1. Pulsa **Liberar y reiniciar**.
2. Activa **Interrumpir enlace B–A**.
3. Pulsa **Luis por nodo B**. Recibe `503` y el cupo sigue libre.
4. Pulsa **Ana por nodo A**. A puede confirmar y devuelve `201`.
5. Restaura el enlace e intenta confirmar a Luis por B: A responde `409` porque el cupo ya está ocupado.

El interruptor impide realmente la delegación HTTP desde B. La web, A, B y el registro REST continúan funcionando; lo que pierde disponibilidad es la confirmación por B que necesita alcanzar A. Un error HTTP no constituye una confirmación exitosa. El sistema no tiene consenso, elección automática de líder, failover ni dos réplicas independientes; es un modelo didáctico de autoridad fija para ilustrar el compromiso de CAP.

Si A deja de responder después de haber recibido una confirmación, B comunica resultado desconocido, porque un timeout no prueba que no se haya adjudicado. Si un proceso termina, se informa en la pantalla y hay que reiniciar la demo para recuperarlo. Los controles de reinicio y red se bloquean mientras hay confirmaciones en curso para mantener reproducibles los escenarios.

### Sin partición: costo de coordinar

1. Pulsa **Liberar y reiniciar**. Confirma a Luis por B sin demora añadida y anota el tiempo.
2. Pulsa **Liberar y reiniciar**, selecciona **800 ms** y confirma otra vez por B.
3. La delegación espera esa demora antes de consultar a A; muestra los eventos y la duración.
4. Explica: «La decisión sigue siendo única, pero esperar coordinación añade tiempo al camino de la respuesta».

Esto ilustra el aspecto latencia/consistencia de PACELC. La demora es artificial, las mediciones pertenecen a localhost y no prueban el rendimiento del SGRA ni comparan dos arquitecturas de producción. Idempotencia, coordinación del cupo y estilo REST son conceptos distintos.

## Guion breve de tres minutos

Practica primero el guion completo y usa después esta versión resumida:

| Tiempo | Acción y frase |
| --- | --- |
| 0:00–0:45 | Registrar y enviar sin motivo. «201 crea una solicitud pendiente; 400 rechaza sin guardar». |
| 0:45–1:30 | Pérdida y reintento sin clave; limpiar y repetir con clave. «Sin respuesta, el resultado es desconocido; con la misma clave recuperamos el registro». |
| 1:30–2:00 | Competir por el cupo. «Son dos operaciones distintas; solo una puede obtenerlo». |
| 2:00–2:35 | Liberar, cortar enlace, probar B y A. «B suspende la confirmación que no puede coordinar; A conserva la autoridad». |
| 2:35–3:00 | Liberar, enlace activo con 800 ms y confirmar por B. «Coordinar añade espera; la demora de esta prueba es artificial». |

El PDF y las notas anteriores describen el prototipo original: allí la idempotencia y los nodos aparecen como propuestas. Esta carpeta implementa una ampliación didáctica local. Al exponer esta versión, aclara que ahora hay idempotencia en memoria y dos procesos con autoridad fija; no presentes la frase anterior de «no implementado» como descripción de esta nueva demo. Las diapositivas y PDF originales se conservan sin cambiar.

## Verificación automática

Desde la raíz, sin tener que abrir la demo manual:

```powershell
node demos/khriz/web/probar-web.mjs
node demos/khriz/probar-rest.mjs
```

La primera prueba inicia y cierra sus propios tres procesos en puertos libres. Comprueba interfaz, validación, pérdida de respuesta, idempotencia y conflicto de contenido, 12 reintentos concurrentes, 20 confirmaciones concurrentes, partición y recuperación, demora de coordinación, cambios durante operaciones en curso y reinicio. La segunda mantiene las 12 comprobaciones del prototipo original. Las pruebas no sobrescriben sus evidencias existentes.

## Archivos

- `demo-web.mjs`: servidor web, solicitudes e idempotencia, pasarela y ciclo de vida de los nodos.
- `nodo.mjs`: proceso A o B, autoridad única y delegación HTTP.
- `http.mjs`: lectura JSON y respuestas HTTP.
- `index.html`, `style.css`, `app.js`: interfaz, inspector y controles.
- `probar-web.mjs`: verificaciones con servicios reales temporales.

Preparado con asistencia de OpenAI Codex. Los resultados de pruebas no acreditan una ejecución personal ni un ensayo del expositor.
