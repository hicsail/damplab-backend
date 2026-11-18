import { NotificationDispatchService } from './notification-dispatch.service';
import { MANDATORY_EVENT_TYPES } from './notification.constants';
import { NotificationService } from './notification.service';

describe('mandatory billing notices (A5)', () => {
  it('names exactly the three billing events', () => {
    expect([...MANDATORY_EVENT_TYPES].sort()).toEqual(['INVOICE_ISSUED', 'INVOICE_VOIDED', 'PAYMENT_RECORDED']);
  });

  it('updatePreferences strips mandatory types from both lists and keeps the rest', async () => {
    const findOneAndUpdate = jest.fn().mockReturnValue({ exec: async (): Promise<object> => ({}) });
    const svc = new NotificationService({} as any, { findOneAndUpdate } as any);
    await svc.updatePreferences('u1', ['INVOICE_ISSUED', 'COMMENT_CREATED'], ['PAYMENT_RECORDED', 'INVOICE_VOIDED', 'SOW_SENT']);
    expect((findOneAndUpdate.mock.calls[0] as any[])[1]).toEqual({ $set: { emailDisabledEventTypes: ['COMMENT_CREATED'], inAppDisabledEventTypes: ['SOW_SENT'] } });
  });

  function dispatcher(muted: string[]): { svc: any; created: jest.Mock; sent: jest.Mock } {
    const created = jest.fn(async () => ({ _id: 'n1' }));
    const sent = jest.fn();
    const notifications = { getPreferences: async () => ({ inAppDisabledEventTypes: muted, emailDisabledEventTypes: muted }), create: created, createIdempotent: created, markEmailSent: jest.fn() };
    const job = { sub: 'owner', email: 'owner@x.org' };
    const svc = new NotificationDispatchService(notifications as any, { send: sent } as any, { findById: async () => job } as any, { getLabStaffGroupMembers: async () => [] } as any);
    return { svc, created, sent };
  }
  const run = (svc: any, eventType: string): Promise<void> => svc.doDispatch({ eventType, title: 't', message: 'm', jobId: 'j1' });

  it('ignores a stored mute of INVOICE_ISSUED, in-app and email', async () => {
    const { svc, created, sent } = dispatcher(['INVOICE_ISSUED']);
    await run(svc, 'INVOICE_ISSUED');
    expect(created).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('still honours a stored mute of COMMENT_CREATED', async () => {
    const { svc, created, sent } = dispatcher(['COMMENT_CREATED']);
    await run(svc, 'COMMENT_CREATED');
    expect(created).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });
});
