import {
  getPostingTimeZoneEnv,
  getQueueFilePath,
  loadDotEnv,
} from '../env.js';
import { formatQueueStatusTable, loadQueue } from '../queue.js';
import { redactErrorMessage } from '../redact.js';
import { DEFAULT_POSTING_TIMEZONE, formatLocalDateTime, validateTimeZone } from '../schedule.js';

async function main(): Promise<void> {
  loadDotEnv();
  const argv = process.argv.slice(2);
  const includeAll = argv.includes('--all');
  const jsonOut = argv.includes('--json');

  const queuePath = getQueueFilePath();
  const timeZone = validateTimeZone(getPostingTimeZoneEnv() ?? DEFAULT_POSTING_TIMEZONE);
  const queue = await loadQueue(queuePath);

  if (jsonOut) {
    const items = includeAll
      ? queue.items
      : queue.items.filter((i) => i.status === 'pending' || i.status === 'failed');
    console.log(
      JSON.stringify(
        {
          queuePath,
          timeZone,
          count: items.length,
          items: items.map((item) => ({
            ...item,
            dueAtLocal: formatLocalDateTime(item.dueAt, timeZone),
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(formatQueueStatusTable(queue, { timeZone, includeAll }));
}

main().catch((error: unknown) => {
  console.error(`Queue status failed: ${redactErrorMessage(error)}`);
  process.exitCode = 1;
});
