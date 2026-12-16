import { createServer } from 'node:http';
import { fork } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { validar } from '../servidor-rest.mjs';
import { bodyJson, json } from './http.mjs';

export async function crearDemo({ port = 8084, quiet = false } = {}) {
  const token = randomUUID();
  const nodes = {};
  const requests = new Map();
  const keys = new Map();
  let nextId = 1;
  let events = [];
  let seq = 0;
  let active = 0;
  let changing = false;
  let stopping = false;
  const log = (source, message) => {
    const event = { id: ++seq, time: new Date().toISOString(), source, message };
    events.push(event);
    events = events.slice(-200);
    if (!quiet) console.log(`[${event.time.slice(11, 23)}] [${source}] ${message}`);
  };

  async function startNode(id) {
    const child = fork(fileURLToPath(new URL('./nodo.mjs', import.meta.url)), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const node = nodes[id] = { child, available: false, holder: null, connected: true, latencyMs: 0 };
    child.on('message', (message) => {
      if (message.type === 'event') log(message.source, message.message);
      if (message.type === 'state') Object.assign(node, { holder: message.holder, connected: message.connected, latencyMs: message.latencyMs });
    });
    child.on('exit', (code) => {
      node.available = false;
      if (!stopping) log('Sistema', `Nodo ${id} terminó (código ${code}). Reinicia la demo para recuperarlo.`);
    });
    await new Promise((resolveReady, reject) => {
      const timeout = setTimeout(() => finish(new Error(`Nodo ${id} no inició a tiempo.`)), 8000);
      function onMessage(message) {
        if (message.type === 'ready') {
          Object.assign(node, { available: true, port: message.port, pid: message.pid });
          finish();
        } else if (message.type === 'fatal') finish(new Error(message.message));
      }
      function onExit() { finish(new Error(`Nodo ${id} terminó durante el arranque.`)); }
      function finish(error) {
        clearTimeout(timeout);
        child.off('message', onMessage);
        child.off('error', finish);
        child.off('exit', onExit);
        error ? reject(error) : resolveReady();
      }
      child.on('message', onMessage);
      child.once('error', finish);
      child.once('exit', onExit);
      child.send({ type: 'start', id, token, authority: nodes.A?.port ? `http://127.0.0.1:${nodes.A.port}` : null });
    });
    log('Sistema', `Nodo ${id} listo: proceso ${node.pid}, puerto ${node.port}.`);
  }

  async function callNode(id, path, body) {
    const node = nodes[id];
    if (!node?.available) throw Object.assign(new Error(`Nodo ${id} no disponible.`), { status: 503 });
    try {
      const response = await fetch(`http://127.0.0.1:${node.port}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Demo-Token': token },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      return { status: response.status, body: await response.json() };
    } catch {
      throw Object.assign(new Error(`Sin respuesta del nodo ${id}. Resultado desconocido; consulta el estado.`), { status: 503 });
    }
  }
  const state = () => ({
    requests: [...requests.values()],
    nodes: Object.fromEntries(Object.entries(nodes).map(([id, n]) => [id, {
      available: n.available, pid: n.pid, port: n.port,
      holder: id === 'A' && n.available ? n.holder : null,
    }])),
    link: { connected: nodes.B?.connected ?? false, latencyMs: nodes.B?.latencyMs ?? 0 },
    events, active,
  });
  const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ]);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    try {
      if (assets.has(path)) {
        if (req.method !== 'GET') return json(res, 405, { error: 'Utiliza GET.' }, { Allow: 'GET' });
        const [file, type] = assets.get(path);
        const data = await readFile(new URL(file, import.meta.url));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'" });
        return res.end(data);
      }
      if (path === '/api/demo/state' && req.method === 'GET') return json(res, 200, state());
      const routes = ['/api/student/requests', '/api/demo/reset', '/api/demo/network', '/api/nodes/A/confirm', '/api/nodes/B/confirm'];
      if (!routes.includes(path)) return json(res, 404, { error: 'Ruta no encontrada.' });
      if (req.method !== 'POST') return json(res, 405, { error: 'Utiliza POST.' }, { Allow: 'POST' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'Origen no permitido.' });
      const body = await bodyJson(req);
      if (changing) return json(res, 409, { error: 'Espera a que termine la preparación del escenario.' });

      if (path === '/api/demo/reset' || path === '/api/demo/network') {
        if (active) return json(res, 409, { error: 'Hay operaciones en curso. Espera antes de cambiar el escenario.' });
        changing = true;
        try {
          if (path.endsWith('/network')) {
            if (!body || typeof body.connected !== 'boolean' || ![0, 800, 1600].includes(body.latencyMs)) {
              return json(res, 400, { error: 'Se requiere connected booleano y latencyMs: 0, 800 o 1600.' });
            }
            const result = await callNode('B', '/configure', body);
            if (result.status === 200) Object.assign(nodes.B, body);
            return json(res, result.status, result.body);
          }
          const scope = body?.scope ?? 'all';
          if (!['all', 'rest', 'nodes'].includes(scope)) return json(res, 400, { error: 'scope: all, rest o nodes.' });
          if (scope !== 'rest') {
            for (const id of ['A', 'B']) {
              const result = await callNode(id, '/reset', {});
              if (result.status !== 200) return json(res, result.status, result.body);
              Object.assign(nodes[id], { holder: null, connected: true, latencyMs: 0 });
            }
          }
          if (scope !== 'nodes') { requests.clear(); keys.clear(); nextId = 1; }
          if (scope === 'all') events = [];
          log('Sistema', `Escenario restablecido: ${scope}. Datos en memoria.`);
          return json(res, 200, { ok: true, scope });
        } finally { changing = false; }
      }

      if (path === '/api/student/requests') {
        const errors = validar(body);
        log('API REST', 'POST /api/student/requests recibido.');
        if (Object.keys(errors).length) {
          log('API REST', `Validación rechazada: ${Object.keys(errors).join(', ')}. HTTP 400, sin insertar.`);
          return json(res, 400, { error: 'Solicitud inválida.', fields: errors });
        }
        const payload = { subjectId: body.subjectId, sessionTypeId: body.sessionTypeId, reason: body.reason.trim(), preferredSchedule: body.preferredSchedule.trim() };
        const key = req.headers['idempotency-key'];
        if (key !== undefined && (!key.trim() || key.length > 128)) return json(res, 400, { error: 'Idempotency-Key debe tener entre 1 y 128 caracteres.' });
        const fingerprint = JSON.stringify(payload);
        let requestId;
        let replay = false;
        // Registro y clave se escriben juntos sin await; se pierden al reiniciar.
        if (key && keys.has(key)) {
          const saved = keys.get(key);
          if (saved.fingerprint !== fingerprint) {
            log('API REST', 'Misma clave con contenido distinto. HTTP 409.');
            return json(res, 409, { error: 'La clave pertenece a otro contenido. Usa una clave nueva para una operación nueva.' });
          }
          requestId = saved.requestId;
          replay = true;
          log('API REST', `Reintento reconocido. Se recupera solicitud ${requestId}; sin duplicar.`);
        } else {
          requestId = nextId++;
          requests.set(requestId, { requestId, studentId: 1, ...payload, status: 'Pendiente' });
          if (key) keys.set(key, { fingerprint, requestId });
          log('API REST', `Solicitud ${requestId} guardada: Pendiente.${key ? ' Clave y resultado conservados en memoria.' : ' Sin clave de idempotencia.'}`);
        }
        if (req.headers['x-demo-drop-response'] === 'true') {
          log('API REST', `Fallo inducido: respuesta retenida DESPUÉS de guardar/recuperar ${requestId}. El cliente agotará su espera de 1 s.`);
          // El cliente aborta la espera explícitamente. Cerrar enseguida una
          // conexión reutilizada puede provocar un reenvío automático de Chrome.
          const timer = setTimeout(() => res.destroy(), 15000);
          res.once('close', () => clearTimeout(timer));
          return;
        }
        log('API REST', `HTTP 201, requestId=${requestId}${replay ? ' (repetición)' : ''}.`);
        return json(res, 201, { requestId }, replay ? { 'Idempotency-Replayed': 'true' } : {});
      }
      active++;
      const id = path.includes('/A/') ? 'A' : 'B';
      const begin = performance.now();
      try {
        const result = await callNode(id, '/confirm', body);
        if (result.body.holder) nodes.A.holder = result.body.holder;
        log('Pasarela', `Nodo ${id}: HTTP ${result.status} en ${Math.round(performance.now() - begin)} ms.`);
        return json(res, result.status, result.body);
      } finally { active--; }
    } catch (error) {
      log('Sistema', error.message);
      if (!res.destroyed) json(res, error.status || 500, { error: error.status ? error.message : 'Fallo interno de la demo.' });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  async function close() {
    stopping = true;
    server.closeAllConnections();
    if (server.listening) await new Promise((done) => server.close(done));
    await Promise.all(Object.values(nodes).map(({ child }) => new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const timer = setTimeout(() => child.kill(), 2000);
      child.once('exit', () => { clearTimeout(timer); done(); });
      if (child.connected) child.send({ type: 'stop' }); else child.kill();
    })));
  }
  try {
    await startNode('A');
    await startNode('B');
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) { await close(); throw error; }
  return { server, close, state, url: `http://127.0.0.1:${server.address().port}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 8084);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('PORT debe ser un entero entre 0 y 65535.');
    process.exitCode = 1;
  } else {
    try {
      const demo = await crearDemo({ port });
      console.log(`\nDemo web SGRA: ${demo.url}\nDatos ficticios en memoria. Ctrl+C detiene los tres procesos.\n`);
      let closing = false;
      for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
        if (closing) return;
        closing = true;
        await demo.close();
      });
    } catch (error) { console.error('No se pudo iniciar: ' + error.message); process.exitCode = 1; }
  }
}
