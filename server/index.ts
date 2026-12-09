import {
  loadProjectEnv,
  validateServerEnv,
  formatMissingEnvMessage,
} from './config/env.js';

// Load project .env from root regardless of cwd BEFORE initializing app/clients
loadProjectEnv();

const envStatus = validateServerEnv();
if (!envStatus.configured) {
  console.error(`[Server Startup Error] ${formatMissingEnvMessage(envStatus)}`);
}

import { app } from './app.js';
import { startMatchSweepScheduler } from './services/matching/matchQueue.js';
import { sendGentleReminders } from './services/reminders.js';

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
  console.log(`[Server] FindIt Express API server running on http://localhost:${PORT}`);
  console.log(
    `[Server] Supabase config status: configured=${envStatus.configured} (urlSource=${envStatus.resolvedUrlSource}, serviceRoleKey=${envStatus.serviceRoleKeyConfigured ? 'present' : 'missing/invalid'})`
  );
  if (envStatus.configured) {
    startMatchSweepScheduler(async () => {
      await sendGentleReminders();
    });
  }
});
