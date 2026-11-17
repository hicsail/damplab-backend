import { Logger } from '@nestjs/common';
import { NotionApiError, NotionClient } from './notion.client';

const res = (status: number, body: unknown, headers: Record<string, string> = {}): any => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (k: string): string | null => headers[k] ?? headers[k.toLowerCase()] ?? null },
  text: async (): Promise<string> => (body === undefined ? '' : JSON.stringify(body))
});

describe('NotionClient', () => {
  let fetchMock: jest.Mock;
  let sleep: jest.Mock;
  let client: NotionClient;
  beforeEach(() => {
    fetchMock = jest.fn();
    sleep = jest.fn(async () => undefined);
    client = new NotionClient({ token: 'ntn_secret', fetchImpl: fetchMock as any, sleep, minIntervalMs: 0 });
  });

  it('sends the bearer token and the pinned Notion-Version', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { object: 'user', name: 'Canvas' }));
    await client.getMe();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.notion.com/v1/users/me');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer ntn_secret', 'Notion-Version': '2026-03-11' });
  });

  it('waits Retry-After seconds on 429 and retries', async () => {
    fetchMock.mockResolvedValueOnce(res(429, { code: 'rate_limited' }, { 'Retry-After': '2' })).mockResolvedValueOnce(res(200, { id: 'p1' }));
    await expect(client.getPage('p1')).resolves.toEqual({ id: 'p1' });
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 429 three times, then gives up with a NotionApiError (four calls in all)', async () => {
    fetchMock.mockResolvedValue(res(429, { code: 'rate_limited', message: 'slow down' }));
    await expect(client.getPage('p1')).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('turns an error body into a NotionApiError with status and code', async () => {
    fetchMock.mockResolvedValueOnce(res(404, { code: 'object_not_found', message: 'Could not find' }));
    const err = await client.getPage('nope').catch((e) => e);
    expect(err).toBeInstanceOf(NotionApiError);
    expect(err).toMatchObject({ status: 404, code: 'object_not_found', message: 'Could not find' });
  });

  it('queries a data source with POST and walks every page (D1)', async () => {
    fetchMock
      .mockResolvedValueOnce(res(200, { results: [{ id: 'a' }], has_more: true, next_cursor: 'c2' }))
      .mockResolvedValueOnce(res(200, { results: [{ id: 'b' }], has_more: false, next_cursor: null }));
    const rows = await client.queryAll('ds1', { filter: { x: 1 } });
    expect(rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.notion.com/v1/data_sources/ds1/query');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ filter: { x: 1 }, page_size: 100, start_cursor: 'c2' });
  });

  it('warns when a list stops at its page cap instead of ending (F8)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async () => res(200, { results: [{ id: 'a' }], has_more: true, next_cursor: 'more' }));
    const rows = await client.queryAll('ds1');
    expect(rows).toHaveLength(50);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stopped at 50 pages/));
    warn.mockRestore();
  });

  it('uploads a file single-part: create, then send as multipart', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { id: 'fu1', status: 'pending' })).mockResolvedValueOnce(res(200, { id: 'fu1', status: 'uploaded' }));
    await expect(client.uploadFile('shot.png', 'image/png', new Uint8Array([1, 2, 3]))).resolves.toBe('fu1');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ mode: 'single_part', filename: 'shot.png', content_type: 'image/png' });
    const send = fetchMock.mock.calls[1];
    expect(send[0]).toBe('https://api.notion.com/v1/file_uploads/fu1/send');
    expect(send[1].body).toBeInstanceOf(FormData);
    expect(send[1].headers['Content-Type']).toBeUndefined();
  });

  it('refuses to call without a token', async () => {
    const bare = new NotionClient({ fetchImpl: fetchMock as any });
    expect(bare.configured).toBe(false);
    await expect(bare.getMe()).rejects.toMatchObject({ code: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
