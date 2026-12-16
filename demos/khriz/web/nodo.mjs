import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { json, bodyJson, sleep } from './http.mjs';

// Dos procesos reales. A es la autoridad fija; B delega por HTTP.
// No hay elección de líder, réplica del cupo ni consenso distribuido.
let config;
let holder = null;
let connected = true;
let latencyMs = 0;
const emit = (message) => process.connected && process.send(message);
const log = (message) => emit({ type: 'event', source: 'Nodo ' + config.id, message });
const publish = () => emit({ type: 'state', holder, connected, latencyMs });

const server = createServer(async (req, res) => {
  if (!config || req.headers['x-demo-token'] !== config.token) {
    return json(res, 403, { error: 'Acceso interno de la demo.' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Utiliza POST.' }, { Allow: 'POST' });
  try {
    const body = await bodyJson(req);
    if (req.url === '/reset') {
      holder = null;
      connected = true;
      latencyMs = 0;
      publish();
      return json(res, 200, { ok: true });
    }
    if (req.url === '/configure' && config.id === 'B') {
      connected = body.connected;
      latencyMs = body.latencyMs;
      publish();
      log(connected ? `Enlace B–A activo. Demora artificial: ${latencyMs} ms.` : 'Enlace B–A interrumpido por el control de la demo.');
      return json(res, 200, { connected, latencyMs });
    }
    if (req.url !== '/confirm') return json(res, 404, { error: 'Ruta no encontrada.' });
    if (!body || typeof body.student !== 'string' || !body.student.trim() || body.student.length > 80) {
      return json(res, 400, { error: 'Indica un estudiante ficticio (máximo 80 caracteres).' });
    }
    log(`Recibido POST /confirm para ${body.student}.`);
    if (config.id === 'B') {
      if (!connected) {
        log('Sin acceso a la autoridad A: confirmación suspendida, HTTP 503.');
        return json(res, 503, { error: 'No se puede coordinar con A. Cupo sin confirmar.', node: 'B' });
      }
      if (latencyMs) {
        log(`Esperando ${latencyMs} ms de demora artificial antes de coordinar.`);
        await sleep(latencyMs);
      }
      // El bloqueo corta la delegación real; no se inventa una respuesta exitosa.
      if (!connected) return json(res, 503, { error: 'El enlace se interrumpió. Cupo sin confirmar.', node: 'B' });
      log('Enviando HTTP POST al proceso A.');
      try {
        const response = await fetch(config.authority + '/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Demo-Token': config.token },
          body: JSON.stringify({ student: body.student, via: 'B' }),
          signal: AbortSignal.timeout(5000),
        });
        const result = await response.json();
        log(`Respuesta de A: HTTP ${response.status}.`);
        return json(res, response.status, { ...result, servedBy: 'B' });
      } catch {
        log('Sin respuesta de A: resultado desconocido para B, HTTP 503.');
        return json(res, 503, { error: 'Sin respuesta de A. El resultado es desconocido; consultar el estado antes de reintentar.', node: 'B' });
      }
    }
    // Esta sección no tiene await: comprueba y adjudica en un único turno
    // del event loop de la única autoridad. No es una transacción duradera.
    if (holder) {
      log(`Cupo ocupado por ${holder.student}. Rechazado ${body.student}, HTTP 409.`);
      return json(res, 409, { error: 'El último cupo ya está ocupado.', holder, authority: 'A' });
    }
    holder = { bookingId: randomUUID(), student: body.student.trim(), via: body.via === 'B' ? 'B' : 'A' };
    publish();
    log(`Cupo adjudicado a ${holder.student}, vía ${holder.via}. HTTP 201.`);
    return json(res, 201, { status: 'Confirmado', holder, authority: 'A' });
  } catch (error) {
    json(res, error.status || 500, { error: error.status ? error.message : 'Fallo interno del nodo.' });
  }
});
server.requestTimeout = 10000;
server.headersTimeout = 8000;

process.on('message', (message) => {
  if (message.type === 'start' && !config) {
    config = message;
    server.listen(0, '127.0.0.1', () => emit({ type: 'ready', port: server.address().port, pid: process.pid }));
  }
  if (message.type === 'stop') {
    server.closeAllConnections();
    server.close(() => process.exit(0));
  }
});
server.on('error', (error) => { emit({ type: 'fatal', message: error.message }); process.exit(1); });
process.on('disconnect', () => process.exit(0));
