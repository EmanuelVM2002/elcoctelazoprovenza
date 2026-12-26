// node --test test/api.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, worker, mesaToken } from './fake-do.mjs';

// Dispositivos de prueba. Si una llamada de cliente no dice cuál es, se asume el primero (D1).
const D1 = 'dispositivo-uno-1', D2 = 'dispositivo-dos-2';
const call = (env, method, path, body, headers = {}) => {
  if (/^\/api\/(mesa|llamar)\?/.test(path) && !/[?&]d=/.test(path)) path += '&d=' + D1;
  if (method === 'POST' && path === '/api/llamar' && body && body.d === undefined) body = { ...body, d: D1 };
  return worker.fetch(new Request('http://sitio' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }), env);
};
const login = async env => (await (await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'clave-de-prueba-local' })).json());

test('la mesa solo es válida con la llave de su QR', async () => {
  const env = makeEnv();
  const k3 = await mesaToken(env.QR_SECRET, 3);
  assert.equal(k3.length, 16);
  assert.equal((await call(env, 'GET', `/api/mesa?m=3&k=${k3}`)).status, 200);
  assert.equal((await call(env, 'GET', `/api/mesa?m=3&k=`)).status, 403, 'sin llave');
  assert.equal((await call(env, 'GET', `/api/mesa?m=3&k=0000000000000000`)).status, 403, 'llave inventada');
  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k3}`)).status, 403, 'llave de otra mesa');
  assert.equal((await call(env, 'GET', `/api/mesa?m=abc&k=${k3}`)).status, 403);
  assert.equal((await call(env, 'GET', `/api/mesa?m=0&k=${await mesaToken(env.QR_SECRET, 0)}`)).status, 403, 'mesa fuera de rango');
});

test('sin secretos configurados nada se valida: no hay valores de respaldo en el código', async () => {
  const env = makeEnv({ QR_SECRET: undefined, ADMIN_USER: undefined, ADMIN_PASS: undefined, SESSION_SECRET: undefined });
  // ni una llave inventada ni una calculada con otro secreto entra
  // 503 = «el servidor no puede comprobar»: la página deja pedir marcando «sin verificar»
  assert.equal((await call(env, 'GET', '/api/mesa?m=1&k=3gaSZmjwJEAqQbbg')).status, 503);
  assert.equal((await call(env, 'GET', '/api/mesa?m=1&k=' + await mesaToken('otro-secreto', 1))).status, 503);
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 1, k: '3gaSZmjwJEAqQbbg' })).status, 503);
  // el inicio de sesión responde «sin configurar», también con las claves que antes estaban en el repositorio
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'Provenza2026*' })).status, 503);
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'undefined', clave: 'undefined' })).status, 503);
  assert.equal((await call(env, 'GET', '/api/llamados')).status, 401);
});

test('los secretos que estuvieron en el repositorio público ya no sirven', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'GET', '/api/mesa?m=1&k=3gaSZmjwJEAqQbbg')).status, 403);
  assert.equal((await call(env, 'GET', '/api/mesa?m=2&k=EFXXu7TDAjE_RvvE')).status, 403);
  assert.equal((await call(env, 'GET', '/api/mesa?m=3&k=wFHLhA75lDIvGQHM')).status, 403);
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'Provenza2026*' })).status, 401);
});

test('la contraseña sale solo del secreto configurado', async () => {
  const env = makeEnv({ ADMIN_PASS: 'nueva-clave' });
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'nueva-clave' })).status, 200);
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'clave-de-prueba-local' })).status, 401);
});

test('llamar al mesero: activo, se ve en la barra, se atiende y se puede volver a llamar', async () => {
  const env = makeEnv();
  const k2 = await mesaToken(env.QR_SECRET, 2), k5 = await mesaToken(env.QR_SECRET, 5);
  let st = await (await call(env, 'GET', `/api/llamar?m=2&k=${k2}`)).json();
  assert.equal(st.activo, false);

  assert.equal((await call(env, 'POST', '/api/llamar', { m: 2, k: k2 })).status, 200);
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 5, k: k5 })).status, 200);
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 2, k: k2 })).status, 200, 'insistir no duplica');
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 2, k: 'falsa' })).status, 403);

  st = await (await call(env, 'GET', `/api/llamar?m=2&k=${k2}`)).json();
  assert.equal(st.activo, true);

  const { token } = await login(env);
  const h = { Authorization: 'Bearer ' + token };
  let lista = await (await call(env, 'GET', '/api/llamados', null, h)).json();
  assert.deepEqual(lista.llamados.map(l => l.mesa), [2, 5], 'orden de llegada');
  assert.equal(lista.llamados[0].veces, 2);

  assert.equal((await call(env, 'POST', '/api/atender', { mesa: 2 }, h)).status, 200);
  lista = await (await call(env, 'GET', '/api/llamados', null, h)).json();
  assert.deepEqual(lista.llamados.map(l => l.mesa), [5]);
  st = await (await call(env, 'GET', `/api/llamar?m=2&k=${k2}`)).json();
  assert.equal(st.activo, false, 'el cliente ve que ya lo atendieron');

  await call(env, 'POST', '/api/llamar', { m: 2, k: k2 });
  st = await (await call(env, 'GET', `/api/llamar?m=2&k=${k2}`)).json();
  assert.equal(st.activo, true, 'puede volver a llamar');
});

test('la barra exige sesión', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'GET', '/api/llamados')).status, 401);
  assert.equal((await call(env, 'POST', '/api/atender', { mesa: 1 })).status, 401);
  assert.equal((await call(env, 'GET', '/api/llamados', null, { Authorization: 'Bearer 9999999999999.firma-falsa' })).status, 401);
  const { token } = await login(env);
  const [exp] = token.split('.');
  assert.equal((await call(env, 'GET', '/api/llamados', null, { Authorization: `Bearer ${Number(exp) + 1}.${token.split('.')[1]}` })).status, 401, 'no se puede alargar la sesión');
  assert.equal((await call(env, 'GET', '/api/llamados', null, { Authorization: 'Bearer ' + token })).status, 200);
});

test('una sesión vencida no sirve', async () => {
  const env = makeEnv();
  const { token } = await login(env);
  const real = Date.now; Date.now = () => real() + 13 * 3600 * 1000;
  try { assert.equal((await call(env, 'GET', '/api/llamados', null, { Authorization: 'Bearer ' + token })).status, 401); }
  finally { Date.now = real; }
});

test('login: credenciales incorrectas y bloqueo tras 5 fallos', async () => {
  const env = makeEnv();
  for (let i = 0; i < 5; i++) {
    const r = await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'mala' });
    assert.equal(r.status, 401);
  }
  const bloqueado = await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'clave-de-prueba-local' });
  assert.equal(bloqueado.status, 429, 'ni la clave buena entra mientras está bloqueado');
});

test('login: un éxito borra los fallos; el usuario también se valida', async () => {
  const env = makeEnv();
  for (let i = 0; i < 3; i++) await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'mala' });
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'otro', clave: 'clave-de-prueba-local' })).status, 401);
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'clave-de-prueba-local' })).status, 200);
});

test('login con clave vacía o ausente no entra', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: '' })).status, 401);
  assert.equal((await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza' })).status, 401);
});

test('la respuesta del servidor nunca trae la contraseña ni los secretos', async () => {
  const env = makeEnv();
  const txt = await (await call(env, 'POST', '/api/login', { usuario: 'BarraProvenza', clave: 'clave-de-prueba-local' })).text();
  for (const s of [env.ADMIN_PASS, env.SESSION_SECRET, env.QR_SECRET]) assert.ok(!txt.includes(s));
});

test('un llamado olvidado se limpia solo a las 3 horas', async () => {
  const env = makeEnv();
  const k1 = await mesaToken(env.QR_SECRET, 1);
  await call(env, 'POST', '/api/llamar', { m: 1, k: k1 });
  const real = Date.now; Date.now = () => real() + 4 * 3600 * 1000;
  try {
    const st = await (await call(env, 'GET', `/api/llamar?m=1&k=${k1}`)).json();
    assert.equal(st.activo, false);
  } finally { Date.now = real; }
});

test('una sola sesión por mesa: el segundo dispositivo es rechazado', async () => {
  const env = makeEnv();
  const k4 = await mesaToken(env.QR_SECRET, 4), k6 = await mesaToken(env.QR_SECRET, 6);
  assert.equal((await call(env, 'GET', `/api/mesa?m=4&k=${k4}&d=${D1}`)).status, 200, 'el primero entra');
  assert.equal((await call(env, 'GET', `/api/mesa?m=4&k=${k4}&d=${D1}`)).status, 200, 'el mismo dispositivo puede volver a escanear');
  const r = await call(env, 'GET', `/api/mesa?m=4&k=${k4}&d=${D2}`);
  assert.equal(r.status, 409, 'el segundo no entra');
  assert.equal((await r.json()).ocupada, true);
  assert.equal((await call(env, 'GET', `/api/mesa?m=6&k=${k6}&d=${D2}`)).status, 200, 'otra mesa sí está libre');
  // el que no es dueño ni puede ver el estado ni llamar al mesero
  assert.equal((await call(env, 'GET', `/api/llamar?m=4&k=${k4}&d=${D2}`)).status, 409);
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 4, k: k4, d: D2 })).status, 409);
  assert.equal((await call(env, 'GET', `/api/llamar?m=4&k=${k4}&d=${D1}`)).status, 200, 'el dueño sigue bien');
  // el identificador es obligatorio y debe tener forma válida
  assert.equal((await worker.fetch(new Request(`http://sitio/api/mesa?m=4&k=${k4}`), env)).status, 400);
  assert.equal((await worker.fetch(new Request(`http://sitio/api/mesa?m=4&k=${k4}&d=corto`), env)).status, 400);
});

test('la barra libera una mesa: el dispositivo cae y otro puede entrar', async () => {
  const env = makeEnv();
  const k2 = await mesaToken(env.QR_SECRET, 2);
  await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`);
  await call(env, 'POST', '/api/llamar', { m: 2, k: k2, d: D1 });
  const { token } = await login(env);
  const h = { Authorization: 'Bearer ' + token };

  let lista = await (await call(env, 'GET', '/api/llamados', null, h)).json();
  assert.deepEqual(lista.mesas.map(m => m.mesa), [2], 'la barra ve la mesa con dispositivo');
  assert.ok(!JSON.stringify(lista).includes(D1), 'nunca se envía el identificador del dispositivo');

  assert.equal((await call(env, 'POST', '/api/liberar', { mesa: 2 })).status, 401, 'liberar exige sesión de la barra');
  const lib = await (await call(env, 'POST', '/api/liberar', { mesa: 2 }, h)).json();
  assert.equal(lib.liberada, true);
  lista = await (await call(env, 'GET', '/api/llamados', null, h)).json();
  assert.deepEqual(lista.mesas, [], 'la mesa queda libre');
  assert.deepEqual(lista.llamados, [], 'y sin llamados pendientes');

  const st = await call(env, 'GET', `/api/llamar?m=2&k=${k2}&d=${D1}`);
  assert.equal(st.status, 409, 'el dispositivo liberado se entera en su siguiente señal');
  assert.equal((await st.json()).sesion, 'expulsado');
  assert.equal((await call(env, 'POST', '/api/llamar', { m: 2, k: k2, d: D1 })).status, 409, 'y no puede llamar');

  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D2}`)).status, 200, 'otro dispositivo entra');
  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`)).status, 409, 'el liberado ya no puede volver mientras D2 la tenga');
  await call(env, 'POST', '/api/liberar', { mesa: 2 }, h);
  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`)).status, 200, 'volviendo a escanear a propósito sí puede entrar');
  assert.equal((await (await call(env, 'POST', '/api/liberar', { mesa: 9 }, h)).json()).liberada, false, 'liberar una mesa vacía no falla');
});

test('quien se cambia de mesa deja libre la anterior, con su llamado', async () => {
  const env = makeEnv();
  const k2 = await mesaToken(env.QR_SECRET, 2), k5 = await mesaToken(env.QR_SECRET, 5);
  await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`);
  await call(env, 'POST', '/api/llamar', { m: 2, k: k2, d: D1 });                          // D1 llama al mesero desde la mesa 2
  assert.equal((await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D1}`)).status, 200, 'D1 escanea la mesa 5');

  const { token } = await login(env);
  const h = { Authorization: 'Bearer ' + token };
  let lista = await (await call(env, 'GET', '/api/llamados', null, h)).json();
  assert.deepEqual(lista.mesas.map(m => m.mesa), [5], 'la barra ya no ve la mesa 2 ocupada');
  assert.deepEqual(lista.llamados, [], 'y el llamado de la mesa 2 desapareció');

  const st = await (await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D2}`)).status;
  assert.equal(st, 200, 'otro cliente puede sentarse en la mesa 2 ya');
  const est = await (await call(env, 'GET', `/api/llamar?m=2&k=${k2}&d=${D2}`)).json();
  assert.equal(est.activo, false, 'y no hereda el llamado del cliente anterior');

  // una señal automática viva de D1 sobre la mesa 2 no la recupera (la mesa 2 ya es de D2)
  assert.equal((await call(env, 'GET', `/api/llamar?m=2&k=${k2}&d=${D1}`)).status, 409);
  // D1 sigue bien en la mesa 5
  assert.equal((await call(env, 'GET', `/api/llamar?m=5&k=${k5}&d=${D1}`)).status, 200);
});

test('si la mesa nueva está ocupada, la anterior no se suelta', async () => {
  const env = makeEnv();
  const k2 = await mesaToken(env.QR_SECRET, 2), k5 = await mesaToken(env.QR_SECRET, 5);
  await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`);
  await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D2}`);                                   // D2 ya tiene la mesa 5
  assert.equal((await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D1}`)).status, 409, 'D1 no puede tomar la mesa 5');
  assert.equal((await call(env, 'GET', `/api/llamar?m=2&k=${k2}&d=${D1}`)).status, 200, 'D1 conserva la mesa 2');
  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D2}`)).status, 409, 'y nadie más la toma');
});

test('quien vuelve a escanear su mesa anterior a propósito la recupera', async () => {
  const env = makeEnv();
  const k2 = await mesaToken(env.QR_SECRET, 2), k5 = await mesaToken(env.QR_SECRET, 5);
  await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`);
  await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D1}`);                                   // se pasa a la 5 (la 2 queda libre)
  assert.equal((await call(env, 'GET', `/api/mesa?m=2&k=${k2}&d=${D1}`)).status, 200, 'regresa a la 2 escaneando su QR');
  assert.equal((await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D2}`)).status, 200, 'y la 5 queda libre para otro');
});

test('si el dueño deja de dar señales, la mesa se libera sola', async () => {
  const env = makeEnv();
  const k5 = await mesaToken(env.QR_SECRET, 5);
  await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D1}`);
  const real = Date.now;
  Date.now = () => real() + 10 * 60 * 1000;
  try {
    await call(env, 'GET', `/api/llamar?m=5&k=${k5}&d=${D1}`);   // señal a los 10 min: renueva
    Date.now = () => real() + 35 * 60 * 1000;
    assert.equal((await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D2}`)).status, 409, 'a los 25 min de la última señal sigue ocupada');
    Date.now = () => real() + 45 * 60 * 1000;
    assert.equal((await call(env, 'GET', `/api/mesa?m=5&k=${k5}&d=${D2}`)).status, 200, 'a los 35 min sin señales queda libre');
    assert.equal((await call(env, 'GET', `/api/llamar?m=5&k=${k5}&d=${D1}`)).status, 409, 'y el dueño anterior ya no es el dueño');
  } finally { Date.now = real; }
});

test('rutas desconocidas dan 404', async () => {
  assert.equal((await call(makeEnv(), 'GET', '/api/nada')).status, 404);
});

// NO CAMBIAR estos dos: los QR de las mesas ya están impresos y dependen de esta fórmula y de este rango.
// Si alguna de estas pruebas falla, el cambio que la rompió dejaría los QR sin funcionar.
test('QR impresos: la llave de cada mesa se sigue calculando igual', async () => {
  assert.equal(await mesaToken('secreto-de-referencia', 7), 'hr_LWLAHwdNnVrNv');
});
test('QR impresos: las mesas 1 a 40 siguen siendo válidas', async () => {
  const env = makeEnv();
  for (let n = 1; n <= 40; n++)
    assert.equal((await call(env, 'GET', `/api/mesa?m=${n}&k=${await mesaToken(env.QR_SECRET, n)}&d=celular-mesa-${n}`)).status, 200, 'mesa ' + n);
});

test('la señal de vida se guarda como mucho una vez por minuto (cupo diario de Cloudflare)', async () => {
  const env = makeEnv();
  const k4 = await mesaToken(env.QR_SECRET, 4);
  const { token } = await login(env);
  const visto = async () => (await (await call(env, 'GET', '/api/llamados', null, { Authorization: 'Bearer ' + token })).json()).mesas[0].visto;
  const real = Date.now, t0 = real();
  try {
    Date.now = () => t0;
    await call(env, 'GET', `/api/mesa?m=4&k=${k4}`);
    Date.now = () => t0 + 30 * 1000;
    await call(env, 'GET', `/api/llamar?m=4&k=${k4}`);
    assert.equal(await visto(), t0, 'a los 30 s no se reescribe');
    Date.now = () => t0 + 61 * 1000;
    await call(env, 'GET', `/api/llamar?m=4&k=${k4}`);
    assert.equal(await visto(), t0 + 61 * 1000, 'pasado el minuto sí');
  } finally { Date.now = real; }
});
