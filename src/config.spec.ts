import config from './config';
import { EVENT_RECIPIENT_MAP } from './notification/notification.constants';

describe('config — the bug tracker moved off ClickUp and n8n', () => {
  it('has no ClickUp block and no n8n triage webhook', () => {
    const c = config();
    expect(c.clickup).toBeUndefined();
    expect(c.agent.bugTriageWebhookUrl).toBeUndefined();
    // The other n8n agents stay.
    expect(Object.keys(c.agent).sort()).toEqual(['labStatusWebhookUrl', 'webhookSecret', 'webhookUrl']);
  });

  it('has no staging-deploy notification type', () => {
    expect(EVENT_RECIPIENT_MAP.BUG_DEPLOYED_TO_STAGING).toBeUndefined();
  });

  it('reads the Notion tracker settings', () => {
    process.env.NOTION_API_TOKEN = 't';
    process.env.NOTION_BUG_DATA_SOURCE_ID = 'ds';
    process.env.CANVAS_ENV = 'Prod';
    const c = config();
    expect(c.notion).toEqual({ apiToken: 't', bugDataSourceId: 'ds', listCacheSeconds: 45, closedPollMinutes: 5 });
    expect(c.canvas).toEqual({ env: 'Prod' });
    delete process.env.NOTION_API_TOKEN;
    delete process.env.NOTION_BUG_DATA_SOURCE_ID;
    delete process.env.CANVAS_ENV;
  });
});
