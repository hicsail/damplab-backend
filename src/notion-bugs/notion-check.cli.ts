import 'reflect-metadata';
import { NotionClient } from './notion.client';
import { readNotionBugSettings } from './notion-bug-settings';
import { formatNotionCheck, notionCheckFailed, runNotionCheck } from './notion-check';

/**
 * `npm run notion:check [-- --read-only]` — proves the token, capabilities and data source before
 * anything is built on them. Without --read-only it creates one row in this CANVAS_ENV, comments on
 * it and moves it to the trash. Exits 1 on any failure.
 */
async function main(argv: string[]): Promise<void> {
  const settings = readNotionBugSettings({
    apiToken: process.env.NOTION_API_TOKEN,
    dataSourceId: process.env.NOTION_BUG_DATA_SOURCE_ID,
    canvasEnv: process.env.CANVAS_ENV
  });
  const client = new NotionClient({ token: process.env.NOTION_API_TOKEN });
  const result = await runNotionCheck(client, settings, { probeWrites: !argv.includes('--read-only') });
  for (const line of formatNotionCheck(result)) console.log(line);
  process.exitCode = notionCheckFailed(result) ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
