import { NotionBugsResolver } from './notion-bugs.resolver';

describe('NotionBugsResolver reads', () => {
  const bugs: any = {
    listForUser: jest.fn(async () => ['item']),
    detailForUser: jest.fn(async () => 'detail'),
    formOptions: jest.fn(async () => 'options'),
    status: jest.fn(async () => 'status'),
    pendingNotion: jest.fn(async () => ['pending'])
  };
  const resolver = new NotionBugsResolver(bugs);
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
});
