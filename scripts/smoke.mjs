const origin = process.argv[2];
if (!origin) throw new Error('Uso: npm run smoke -- https://dominio[/subcarpeta]');
const base = origin.replace(/\/$/, '');
for (const [path, status, json] of [
  ['/api/hello', 200, true],
  ['/api/health', 200, true],
  ['/api/auth/session', 200, true],
  ['/api/unknown', 404, true],
  ['/api/demo/note', 401, true],
  ['/', 200, false],
]) {
  const response = await fetch(base + path);
  if (response.status !== status) throw new Error(`Smoke falló: ${path} HTTP ${response.status}`);
  if (json) {
    if (!response.headers.get('content-type')?.includes('application/json'))
      throw new Error(`Respuesta no JSON: ${path}`);
    await response.json();
  }
}
console.log(
  'Smoke público completado. Login y recursos requieren la comprobación autenticada del navegador.',
);
