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
});
