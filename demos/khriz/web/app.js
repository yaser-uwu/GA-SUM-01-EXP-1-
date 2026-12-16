const $ = (id) => document.getElementById(id);
const subjectNames = { 1: 'Redes', 2: 'Programación', 3: 'Bases de datos' };
let state;
let busy = false;
let operationKey = crypto.randomUUID();
let operation = null;
let lastCommand = '';
let renderedEvents = '';
let renderedRequests = '';
let selectedTab = 'rest';

function notice(message, kind = '') {
  $('notice').textContent = message;
  $('notice').className = 'notice ' + kind;
}
function updateKey() {
  $('operation-key').textContent = $('idempotent').checked ? operationKey : 'Sin clave · el reintento puede duplicar';
}
function newOperation() {
  operationKey = crypto.randomUUID();
  operation = null;
  $('retry').disabled = true;
  $('retry-hint').textContent = 'Primero ejecuta una operación. El reintento conservará su contenido original.';
  updateKey();
}
function payload() {
  return { subjectId: Number($('subject').value), sessionTypeId: 1, reason: $('reason').value, preferredSchedule: $('schedule').value };
}
function shellQuote(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function commandFor(path, body, headers) {
  // Evita las diferencias de escapado de JSON entre PowerShell 5 y 7:
  // se escribe UTF-8 sin BOM y curl lee el cuerpo desde un archivo.
  const json = JSON.stringify(body);
  return `$demoJson = ${shellQuote(json)}\n[IO.File]::WriteAllText((Join-Path $PWD 'sgra-peticion.json'), $demoJson, [Text.UTF8Encoding]::new($false))\ncurl.exe -i ${headers['X-Demo-Drop-Response'] ? '--max-time 1 ' : ''}-X POST ${shellQuote(location.origin + path)} ` + Object.entries(headers).map(([k, v]) => '-H ' + shellQuote(k + ': ' + v)).join(' ') + " --data-binary '@sgra-peticion.json'";
}
function beginInspector(path, body, headers) {
  $('http-request').textContent = `POST ${path} HTTP/1.1\nHost: ${location.host}\n` + Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join('\n') + '\n\n' + JSON.stringify(body, null, 2);
  lastCommand = commandFor(path, body, headers);
  $('curl-command').textContent = lastCommand;
  $('copy-command').disabled = false;
  $('request-time').textContent = new Date().toLocaleTimeString('es-EC', { hour12: false });
  $('http-response').textContent = 'Esperando respuesta…';
  $('response-badge').textContent = 'En curso';
  $('response-badge').className = 'response-badge wait';
}
async function send(path, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  beginInspector(path, body, headers);
  const start = performance.now();
  try {
    const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(extraHeaders['X-Demo-Drop-Response'] ? 1000 : 12000) });
    const data = await response.json();
    const ms = Math.round(performance.now() - start);
    beginInspector(path, body, headers);
    $('http-response').textContent = `HTTP ${response.status} ${response.statusText}\n` + (response.headers.get('idempotency-replayed') ? 'Idempotency-Replayed: true\n' : '') + '\n' + JSON.stringify(data, null, 2);
    $('response-badge').textContent = `${response.status} · ${ms} ms`;
    $('response-badge').className = 'response-badge ' + (response.ok ? 'ok' : 'bad');
    return { status: response.status, data, ms };
  } catch {
    const ms = Math.round(performance.now() - start);
    beginInspector(path, body, headers);
    $('http-response').textContent = 'Sin respuesta HTTP.\n\nEl cliente desconoce si la operación se guardó. Consulta el registro de observación y reintenta la misma operación para comparar.';
    $('response-badge').textContent = `Sin respuesta · ${ms} ms`;
    $('response-badge').className = 'response-badge wait';
    return { status: 0, data: null, ms };
  }
}
function lock(value) {
  busy = value;
  document.querySelectorAll('button:not([role=tab]):not(#copy-command), input, select, textarea').forEach((element) => { element.disabled = value; });
  $('retry').disabled = value || !operation;
}
async function action(work) {
  if (busy) return;
  lock(true);
  try { await work(); }
  catch (error) { notice('No se pudo completar: ' + error.message, 'error'); }
  finally { await refresh(); lock(false); if (state) renderState(state); }
}
async function restRequest({ drop = false, retry = false, invalid = false } = {}) {
  if (!retry) {
    operation = { body: invalid ? { ...payload(), reason: '' } : payload(), key: $('idempotent').checked ? operationKey : null };
  }
  const headers = {};
  if (operation.key) headers['Idempotency-Key'] = operation.key;
  if (drop) headers['X-Demo-Drop-Response'] = 'true';
  const result = await send('/api/student/requests', operation.body, headers);
  $('retry-hint').textContent = 'Reintento preparado con el mismo JSON' + (operation.key ? ' y la misma clave.' : ', sin clave de idempotencia.');
  if (result.status === 0) notice('Respuesta perdida. El cliente no sabe si se guardó; observa el servidor y pulsa «Reintentar operación».', 'warning');
  else if (result.status === 201) notice(`Solicitud ${result.data.requestId}: Pendiente. ${retry ? (operation.key ? 'El reintento conserva el identificador; no añade otro registro.' : 'Sin clave, el reintento añade otro registro.') : 'Registrar no confirma un cupo.'}`, 'success');
  else if (result.status === 400) notice('Validación rechazada. Revisa la respuesta: el servidor no creó una solicitud.', 'warning');
  else notice(result.data?.error || 'No se pudo registrar.', 'warning');
}

async function reset(scope) {
  const result = await send('/api/demo/reset', { scope });
  if (result.status !== 200) { notice(result.data?.error || 'No se pudo restablecer.', 'error'); return; }
  if (scope !== 'nodes') newOperation();
  if (scope !== 'rest') $('race-results').replaceChildren();
  notice(scope === 'rest' ? 'REST limpio. Elige si usarás clave, provoca la pérdida y reintenta.' : scope === 'nodes' ? 'Último cupo libre. Enlace activo y demora desactivada.' : 'Demo restablecida. Empieza por registrar una solicitud.', 'success');
}
async function configureNetwork() {
  const result = await send('/api/demo/network', { connected: !$('partition').checked, latencyMs: Number($('latency').value) });
  if (result.status !== 200) return notice(result.data?.error || 'No se pudo cambiar el enlace.', 'error');
  notice(result.data.connected ? `Enlace activo. Demora artificial añadida: ${result.data.latencyMs} ms al pasar por B.` : 'Partición inducida: B no puede llegar a A y suspende la confirmación. A sigue disponible.', result.data.connected ? '' : 'warning');
}
function resultChip(node, result) {
  const el = document.createElement('span');
  el.className = 'race-result';
  el.textContent = `${node} · ${result.status || 'Sin respuesta'} · ${result.ms} ms`;
  return el;
}
async function confirm(node, student) {
  const result = await send(`/api/nodes/${node}/confirm`, { student });
  $('race-results').replaceChildren(resultChip(node, result));
  notice(result.status === 201 ? `${student} obtuvo el último cupo. La decisión pertenece a A.` : result.status === 409 ? 'El cupo ya está ocupado. La segunda confirmación recibe 409.' : result.data?.error || 'Resultado desconocido: consulta el estado.', result.status === 201 ? 'success' : 'warning');
}
async function race() {
  $('race-results').replaceChildren();
  notice('Enviando dos operaciones diferentes a la vez. La autoridad A adjudica una sola plaza.');
  const results = await Promise.all([
    send('/api/nodes/A/confirm', { student: 'Ana' }),
    send('/api/nodes/B/confirm', { student: 'Luis' }),
  ]);
  $('race-results').replaceChildren(...results.map((r, i) => resultChip(i === 0 ? 'A / Ana' : 'B / Luis', r)));
  const wins = results.filter((r) => r.status === 201).length;
  notice(wins === 1 ? 'Una confirmación exitosa. Compara los dos códigos y sus tiempos; el inspector muestra la última respuesta recibida.' : 'No hubo una confirmación nueva. Revisa el estado del cupo y del enlace; libera el cupo para repetir.', wins === 1 ? 'success' : 'warning');
}
function renderState(next) {
  state = next;
  $('connection').textContent = next.nodes.A.available && next.nodes.B.available ? 'Servicios locales activos' : 'Un nodo no está disponible';
  $('connection').className = 'connection ' + (next.nodes.A.available && next.nodes.B.available ? 'ready' : 'failed');
  $('request-count').textContent = next.requests.length;
  const signature = JSON.stringify(next.requests);
  if (signature !== renderedRequests) {
    renderedRequests = signature;
    const rows = next.requests.slice(-8).reverse().map((request) => {
      const tr = document.createElement('tr');
      for (const text of ['#' + request.requestId, subjectNames[request.subjectId] || 'Asignatura ' + request.subjectId, request.status]) {
        const td = document.createElement('td');
        td.textContent = text;
        if (text === 'Pendiente') { const span = document.createElement('span'); span.className = 'pending'; span.textContent = text; td.replaceChildren(span); }
        tr.append(td);
      }
      return tr;
    });
    if (!rows.length) { const row = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 3; td.className = 'empty'; td.textContent = 'Todavía no hay solicitudes.'; row.append(td); rows.push(row); }
    $('request-rows').replaceChildren(...rows);
  }
  for (const id of ['A', 'B']) {
    const node = next.nodes[id];
    $(`node-${id.toLowerCase()}-process`).textContent = node.available ? `PID ${node.pid} · :${node.port}` : 'Proceso no disponible';
  }
  const holder = next.nodes.A.holder;
  $('slot-status').textContent = !next.nodes.A.available ? 'Estado desconocido: A no disponible' : holder ? `Confirmado para ${holder.student}` : 'Último cupo disponible';
  $('slot-number').textContent = !next.nodes.A.available ? '?' : holder ? '0' : '1';
  $('slot-status').closest('.slot').className = 'slot ' + (!next.nodes.A.available ? 'unknown' : holder ? 'occupied' : '');
  $('link-label').textContent = next.link.connected ? 'HTTP activo' : 'Interrumpido';
  $('link-symbol').textContent = next.link.connected ? '↔' : '×';
  $('link-label').closest('.link').className = 'link ' + (next.link.connected ? '' : 'broken');
  if (!busy) { $('partition').checked = !next.link.connected; $('latency').value = next.link.latencyMs; }
  $('network-explanation').textContent = !next.link.connected ? 'CAP: B no puede coordinar con la autoridad y responde 503. A conserva su autoridad y puede confirmar. El sistema no se detiene por completo.' : next.link.latencyMs ? `PACELC: B espera ${next.link.latencyMs} ms artificiales antes de consultar a A. Compara las duraciones locales; el cupo sigue siendo único.` : 'Con el enlace activo, B consulta a A antes de responder. Ambas entradas respetan un único cupo.';
  const eventSignature = next.events.map((e) => e.id).join(',');
  if (eventSignature !== renderedEvents) {
    renderedEvents = eventSignature;
    const area = $('events');
    const atBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 50;
    area.replaceChildren(...next.events.map((event) => {
      const el = document.createElement('div'); el.className = 'event';
      const meta = document.createElement('div'); meta.className = 'event-meta'; meta.textContent = `${new Date(event.time).toLocaleTimeString('es-EC', { hour12: false })} · ${event.source}`;
      const message = document.createElement('div'); message.className = 'event-message'; message.textContent = event.message;
      el.append(meta, message); return el;
    }));
    if (atBottom) area.scrollTop = area.scrollHeight;
    $('event-count').textContent = `${next.events.length} eventos`;
  }
}
async function refresh() {
  try {
    const response = await fetch('/api/demo/state', { signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error('Estado no disponible');
    renderState(await response.json());
    return true;
  } catch {
    $('connection').textContent = 'Sin conexión al servidor';
    $('connection').className = 'connection failed';
    return false;
  }
}
function selectTab(name) {
  selectedTab = name;
  for (const id of ['rest', 'nodes']) {
    $(`tab-${id}`).setAttribute('aria-selected', String(id === name));
    $(`tab-${id}`).tabIndex = id === name ? 0 : -1;
    $(`panel-${id}`).hidden = id !== name;
  }
  notice(name === 'rest' ? 'Empieza con una solicitud válida. Después prueba la validación y los reintentos.' : 'Libera el cupo para cada escenario. Compara competencia, partición y demora al coordinar.');
}
for (const id of ['rest', 'nodes']) {
  $(`tab-${id}`).addEventListener('click', () => selectTab(id));
  $(`tab-${id}`).addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'rest' : event.key === 'End' ? 'nodes' : selectedTab === 'rest' ? 'nodes' : 'rest';
    selectTab(next); $(`tab-${next}`).focus();
  });
}
$('request-form').addEventListener('submit', (event) => { event.preventDefault(); action(() => restRequest({})); });
$('invalid').addEventListener('click', () => action(() => restRequest({ invalid: true })));
$('drop').addEventListener('click', () => action(() => restRequest({ drop: true })));
$('retry').addEventListener('click', () => action(() => restRequest({ retry: true })));
$('new-operation').addEventListener('click', () => { newOperation(); notice('Nueva operación preparada. Su clave será distinta de la anterior.'); });
$('idempotent').addEventListener('change', () => { newOperation(); notice($('idempotent').checked ? 'Clave activada para una operación nueva. Guarda y pierde la respuesta; luego reintenta.' : 'Sin clave para la nueva operación. Reintentar puede crear un duplicado.'); });
$('reset-all').addEventListener('click', () => action(() => reset('all')));
$('reset-rest').addEventListener('click', () => action(() => reset('rest')));
$('reset-nodes').addEventListener('click', () => action(() => reset('nodes')));
$('partition').addEventListener('change', () => action(configureNetwork));
$('latency').addEventListener('change', () => action(configureNetwork));
$('confirm-a').addEventListener('click', () => action(() => confirm('A', 'Ana')));
$('confirm-b').addEventListener('click', () => action(() => confirm('B', 'Luis')));
$('race').addEventListener('click', () => action(race));
$('copy-command').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(lastCommand); $('copy-command').textContent = 'Copiado'; setTimeout(() => { $('copy-command').textContent = 'Copiar'; }, 1500); }
  catch { notice('Selecciona el comando del inspector y cópialo manualmente.', 'warning'); }
});
updateKey();
if (await refresh()) notice('Empieza con una solicitud válida. Después prueba la validación y los reintentos.');
else notice('No se pudo conectar. Inicia la demo con el comando indicado en la guía.', 'error');
// Sondeo secuencial para que los estados no lleguen fuera de orden.
async function poll() { await refresh(); setTimeout(poll, 650); }
setTimeout(poll, 650);
