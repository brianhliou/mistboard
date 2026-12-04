// Production entrypoint for the fog-only engine service (fog-engine-service.ts).
// scripts/start.mjs runs this when RAILWAY_SERVICE_NAME is `fog-engine` or
// MISTBOARD_PROCESS is `fog-engine`; on a VM run `node apps/server/dist/fog-engine-main.js`.
// Deploy note: docs-private/research/fog-engine-service-deploy-2026-12.md.
import { startFogEngineService, stopFogEngineService } from './fog-engine-service.js';

let stopping = false;

try {
  const service = await startFogEngineService();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void stopFogEngineService(service).then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
} catch (err) {
  console.error(
    JSON.stringify({
      level: 'error',
      kind: 'fog_engine_service_boot_failed',
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
}
