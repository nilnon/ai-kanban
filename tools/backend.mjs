import { createServer } from '../apps/api/app.mjs';

export const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
export async function startBackend() {
  const app = await createServer();
  await app.listen({ host: process.env.API_HOST || '127.0.0.1', port: Number(process.env.API_PORT || 8018) });
  return app;
}

if (process.argv[1]?.endsWith('/tools/backend.mjs')) {
  startBackend().catch((error) => { console.error(error); process.exitCode = 1; });
}
