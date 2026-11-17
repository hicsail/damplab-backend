import { NotionBugsResolver } from './notion-bugs.resolver';

describe('NotionBugsResolver', () => {
  const bugs: any = {
    listForUser: jest.fn(async () => ['item']),
    detailForUser: jest.fn(async () => 'detail'),
    formOptions: jest.fn(async () => 'options'),
    status: jest.fn(async () => 'status'),
    pendingNotion: jest.fn(async () => ['pending'])
  };
  const writer: any = {
    report: jest.fn(async () => 'report'),
    attachmentUploadUrls: jest.fn(async () => ['u']),
    addAttachments: jest.fn(async () => 'withFiles'),
    retry: jest.fn(async () => 'item'),
    commentUploadUrls: jest.fn(async () => ['cu']),
    addComment: jest.fn(async () => 'comment')
  };
  const resolver = new NotionBugsResolver(bugs, writer);
  const user = { sub: 's1' } as any;

  it('delegates every read with the caller', async () => {
    await expect(resolver.bugItems(user)).resolves.toEqual(['item']);
    await expect(resolver.bugItem('p1', user)).resolves.toBe('detail');
    expect(bugs.detailForUser).toHaveBeenCalledWith('p1', user);
    await expect(resolver.bugFormOptions()).resolves.toBe('options');
    await expect(resolver.bugTrackerStatus(true)).resolves.toBe('status');
    expect(bugs.status).toHaveBeenCalledWith(true);
    await expect(resolver.bugReportsPendingNotion()).resolves.toEqual(['pending']);
  });

  it('delegates every mutation with the caller', async () => {
    await expect(resolver.reportBug({} as any, user)).resolves.toBe('report');
    await expect(resolver.createBugAttachmentUploadUrls('r1', [], user)).resolves.toEqual(['u']);
    await expect(resolver.addBugAttachments('r1', [], user)).resolves.toBe('withFiles');
    await expect(resolver.retryBugToNotion('r1')).resolves.toBe('item');
    await expect(resolver.createBugCommentUploadUrls('p1', [], user)).resolves.toEqual(['cu']);
    await expect(resolver.addBugComment('p1', 'hi', null, user)).resolves.toBe('comment');
    expect(writer.addComment).toHaveBeenCalledWith('p1', 'hi', null, user);
  });
});
