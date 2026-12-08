import { app } from './app.js';
import { startMatchSweepScheduler } from './services/matching/matchQueue.js';
import { sendGentleReminders } from './services/reminders.js';

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
  console.log(`[Server] FindIt Express API server running on http://localhost:${PORT}`);
  startMatchSweepScheduler(async () => {
    await sendGentleReminders();
  });
});

