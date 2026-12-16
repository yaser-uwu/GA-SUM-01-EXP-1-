import assert from 'node:assert/strict';
import { crearDemo } from './demo-web.mjs';

const demo = await crearDemo({ port: 0, quiet: true });
let passed = 0;
const valid = { subjectId: 1, sessionTypeId: 1, reason: 'Necesito reforzar redes.', preferredSchedule: 'Martes 15:00' };
const ok = (message) => { console.log('OK - ' + message); passed++; };
async function post(path, body, headers = {}) {
  const response = await fetch(demo.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(headers['X-Demo-Drop-Response'] ? 1000 : 12000) });
  return { status: response.status, headers: response.headers, body: await response.json() };
}
const reset = (scope = 'all') => post('/api/demo/reset', { scope });
const confirm = (node, student) => post(`/api/nodes/${node}/confirm`, { student });
const network = (connected, latencyMs = 0) => post('/api/demo/network', { connected, latencyMs });
try {
  const page = await fetch(demo.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Inspector HTTP/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  for (const path of ['/app.js', '/style.css']) assert.equal((await fetch(demo.url + path)).status, 200);
  ok('Interfaz y recursos disponibles, con política de contenido local.');

  assert.notEqual(demo.state().nodes.A.pid, demo.state().nodes.B.pid);
  assert.notEqual(demo.state().nodes.A.pid, process.pid);
  ok('A y B se ejecutan en procesos independientes del servidor web.');

  const first = await post('/api/student/requests', valid);
  assert.equal(first.status, 201);
  assert.deepEqual(first.body, { requestId: 1 });
  assert.equal(demo.state().requests[0].status, 'Pendiente');
  assert.equal(demo.state().nodes.A.holder, null);
  ok('REST válido crea una solicitud pendiente; no confirma un cupo.');

  assert.equal((await post('/api/student/requests', { ...valid, reason: '' })).status, 400);
  assert.equal(demo.state().requests.length, 1);
  const malformed = await fetch(demo.url + '/api/student/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await post('/api/student/requests', null)).status, 400);
  ok('Sin motivo, JSON inválido y cuerpo nulo se rechazan sin insertar.');

  await reset('rest');
  await assert.rejects(post('/api/student/requests', valid, { 'X-Demo-Drop-Response': 'true' }));
  assert.equal(demo.state().requests.length, 1);
  assert.equal((await post('/api/student/requests', valid)).body.requestId, 2);
  assert.equal(demo.state().requests.length, 2);
  ok('Pérdida real de respuesta después del guardado; sin clave el reintento duplica.');

  await reset('rest');
  const keyed = { 'Idempotency-Key': 'operacion-1' };
  await assert.rejects(post('/api/student/requests', valid, { ...keyed, 'X-Demo-Drop-Response': 'true' }));
  const replay = await post('/api/student/requests', valid, keyed);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.requestId, 1);
  assert.equal(replay.headers.get('idempotency-replayed'), 'true');
  assert.equal(demo.state().requests.length, 1);
  ok('Con clave, la respuesta perdida se recupera con el identificador original.');

  assert.equal((await post('/api/student/requests', { ...valid, reason: 'Otro motivo completamente diferente.' }, keyed)).status, 409);
  assert.equal(demo.state().requests.length, 1);
  assert.equal((await post('/api/student/requests', valid, { 'Idempotency-Key': 'operacion-2' })).body.requestId, 2);
  ok('Clave con contenido distinto recibe 409; una clave nueva crea otra operación.');

  await reset('rest');
  const repetitions = await Promise.all(Array.from({ length: 12 }, () => post('/api/student/requests', valid, keyed)));
  assert.ok(repetitions.every((r) => r.status === 201 && r.body.requestId === 1));
  assert.equal(demo.state().requests.length, 1);
  ok('Doce reintentos simultáneos con la misma clave crean un solo registro.');

  await reset('nodes');
  const competition = await Promise.all(Array.from({ length: 20 }, (_, i) => confirm(i % 2 ? 'B' : 'A', `Estudiante ${i}`)));
  assert.equal(competition.filter((r) => r.status === 201).length, 1);
  assert.equal(competition.filter((r) => r.status === 409).length, 19);
  const bookingIds = new Set(competition.map((r) => r.body.holder.bookingId));
  assert.equal(bookingIds.size, 1);
  ok('Veinte confirmaciones simultáneas entre A y B: una adjudicación y diecinueve conflictos.');

  await reset('nodes');
  await network(false);
  assert.equal((await confirm('B', 'Luis')).status, 503);
  assert.equal(demo.state().nodes.A.holder, null);
  assert.equal((await post('/api/student/requests', valid)).status, 201);
  assert.equal((await confirm('A', 'Ana')).status, 201);
  await network(true);
  assert.equal((await confirm('B', 'Luis')).status, 409);
  ok('Partición: B suspende, REST y A siguen; al reconectar se respeta el cupo ocupado.');

  await reset('nodes');
  await network(true, 800);
  const started = performance.now();
  const delayed = await confirm('B', 'Luis');
  assert.equal(delayed.status, 201);
  assert.ok(performance.now() - started >= 780);
  assert.equal(demo.state().nodes.A.holder.student, 'Luis');
  ok('Demora artificial de 800 ms observada en la delegación HTTP real de B a A.');

  await reset('nodes');
  await network(true, 1600);
  const inFlight = confirm('B', 'Luis');
  const deadline = performance.now() + 4000;
  while (!demo.state().active && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(demo.state().active > 0);
  assert.equal((await reset('nodes')).status, 409);
  assert.equal((await network(false)).status, 409);
  assert.equal((await inFlight).status, 201);
  ok('Reinicio y cambios de red se bloquean durante confirmaciones en curso.');

  assert.equal((await post('/api/demo/network', { connected: 'no', latencyMs: -1 })).status, 400);
  assert.equal((await post('/api/demo/reset', { scope: 'otro' })).status, 400);
  assert.equal((await confirm('A', '')).status, 400);
  assert.equal((await fetch(demo.url + '/api/nodes/A/confirm')).status, 405);
  assert.equal((await fetch(demo.url + '/no-existe')).status, 404);
  const crossOrigin = await post('/api/demo/reset', {}, { Origin: 'https://otro.example' });
  assert.equal(crossOrigin.status, 403);
  const large = await post('/api/student/requests', { ...valid, reason: 'a'.repeat(17000) });
  assert.equal(large.status, 413);
  ok('Validación de controles, métodos, rutas, origen y tamaño del cuerpo.');

  await reset();
  assert.equal(demo.state().requests.length, 0);
  assert.equal(demo.state().nodes.A.holder, null);
  assert.equal(demo.state().link.connected, true);
  assert.equal(demo.state().link.latencyMs, 0);
  const finalState = await (await fetch(demo.url + '/api/demo/state')).json();
  assert.ok(finalState.events.some((e) => e.source === 'Sistema'));
  ok('Reinicio completo deja solicitudes vacías, cupo libre y enlace restaurado.');
  console.log(`\n${passed} grupos de comprobaciones aprobados.`);
} finally {
  await demo.close();
}
