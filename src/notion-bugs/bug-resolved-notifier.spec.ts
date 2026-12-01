import { BugResolvedNotifier } from './bug-resolved-notifier';

function harness(prefs = { inAppDisabledEventTypes: [] as string[], emailDisabledEventTypes: [] as string[] }): any {
  const notifications: any = {
    getPreferences: jest.fn(async () => prefs),
    createIdempotent: jest.fn(async () => ({ _id: 'n1' })),
    markEmailSent: jest.fn(async () => undefined)
  };
  const email: any = { send: jest.fn() };
  return { notifier: new BugResolvedNotifier(notifications, email), notifications, email };
}
const report: any = { _id: 'r1', name: 'Total wrong', reporterSub: 's1', reporterEmail: 'pat@bu.edu' };
const row: any = { id: 'page-1', name: 'Invoice totals (merged)' };

describe('BugResolvedNotifier (R10)', () => {
  it('notifies in-app under the sub and by email, with the pinned text and link', async () => {
    const { notifier, notifications, email } = harness();
    await notifier.notify(report, row);
    expect(notifications.createIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientSub: 's1',
        recipientEmail: 'pat@bu.edu',
        eventType: 'BUG_RESOLVED',
        title: 'Your report "Total wrong" was marked resolved',
        link: '/bugs?id=page-1',
        operationId: 'BUG_RESOLVED:r1'
      })
    );
    expect(email.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'pat@bu.edu', subject: '[DampLab] Your report "Total wrong" was marked resolved', link: '/bugs?id=page-1' }));
    expect(notifications.markEmailSent).toHaveBeenCalledWith('n1');
  });

  it("links a merged child's reporter to their own row, not the parent, which is a summary (F33, A7)", async () => {
    const { notifier, notifications, email } = harness();
    await notifier.notify({ ...report, notionPageId: 'child-page' }, row);
    expect(notifications.createIdempotent.mock.calls[0][0].link).toBe('/bugs?id=child-page');
    expect(email.send.mock.calls[0][0].link).toBe('/bugs?id=child-page');
  });

  it('logs and swallows a failure after the email was handed off, so the claim is not released (F22)', async () => {
    const { notifier, notifications, email } = harness();
    notifications.markEmailSent.mockRejectedValueOnce(new Error('mongo down'));
    await expect(notifier.notify(report, row)).resolves.toBeUndefined();
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('honours each preference list separately', async () => {
    const off = harness({ inAppDisabledEventTypes: ['BUG_RESOLVED'], emailDisabledEventTypes: [] });
    await off.notifier.notify(report, row);
    expect(off.notifications.createIdempotent).not.toHaveBeenCalled();
    expect(off.email.send).toHaveBeenCalled();
    const noMail = harness({ inAppDisabledEventTypes: [], emailDisabledEventTypes: ['BUG_RESOLVED'] });
    await noMail.notifier.notify(report, row);
    expect(noMail.email.send).not.toHaveBeenCalled();
  });

  it('falls back to an email pseudo-sub for an older report with no sub', async () => {
    const { notifier, notifications } = harness();
    await notifier.notify({ ...report, reporterSub: undefined }, row);
    expect(notifications.getPreferences).toHaveBeenCalledWith('email:pat@bu.edu');
    expect(notifications.createIdempotent.mock.calls[0][0].recipientSub).toBe('email:pat@bu.edu');
  });
});
