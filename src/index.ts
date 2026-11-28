import { createProductionApp } from './presentation/production-app';
import { client } from './infrastructure/database/connection';

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '127.0.0.1';
const app = createProductionApp();
app.listen({ port, hostname });
console.log(`Oficina API disponível em http://localhost:${port}/openapi`);

// Encerramento gracioso: o Kubernetes envia SIGTERM antes de remover o pod do Service.
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} recebido; encerrando conexões.`);
  await app.stop();
  await client.end({ timeout: 5 });
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
