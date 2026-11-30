import { randomUUID, timingSafeEqual } from 'node:crypto';
import { startStudioServer } from '../server/http.mjs';
import { serviceKey, serviceBuild, proof } from '../server/service-identity.mjs';

export async function connectStudio(options) {
  try {
    const server = await startStudioServer(options);
    return { owned: true, origin: 'http://127.0.0.1:' + server.address().port, server };
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
  }
  const origin = 'http://127.0.0.1:' + options.port;
  try {
    const challenge = randomUUID();
    const expected = proof(serviceKey(options.dataDir), serviceBuild(), challenge);
    const response = await fetch(origin + '/api/service/' + challenge, {
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    const actual = response.ok && (await response.json());
    if (
      typeof actual?.proof === 'string' &&
      /^[a-f0-9]{64}$/.test(actual.proof) &&
      timingSafeEqual(Buffer.from(expected), Buffer.from(actual.proof))
    ) {
      return { owned: false, origin };
    }
  } catch {
    /* The listener must prove it owns this workspace and serves this build. */
  }
  throw new Error(
    'Another service is using port ' +
      options.port +
      '. Save open browser drafts, stop the older service, then reopen Margin Studio.',
  );
}
