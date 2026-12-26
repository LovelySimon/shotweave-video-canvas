import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge, ROUTE_PREFIX, resolvePort } from './bridge.js';
import { createBackendSupervisor } from './backend.js';

export const inject = ['webServer', 'subprocess'];

export async function apply(ctx) {
  const port = resolvePort(process.env.SHOTWEAVE_DSH_PORT);
  const pluginDir = dirname(fileURLToPath(import.meta.url));
  const supervisor = createBackendSupervisor({ port, subprocess: ctx.subprocess, pluginDir });
  const bridge = createBridge(port, { unavailableDetail: () => supervisor.unavailableDetail() });
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: ROUTE_PREFIX, auth: 'required', handler: bridge,
  }), 'shotweave: authenticated loopback bridge');
  ctx.effect(() => () => supervisor.stop(), 'shotweave: stop the backend started by this plugin');
  await supervisor.start();
}
