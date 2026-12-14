import { Logger } from '@nestjs/common';
import { NOTION_API_BASE, NOTION_VERSION } from './notion-bug-schema';

export class NotionApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'NotionApiError';
  }
}

export interface NotionClientOptions {
  token?: string | null;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Minimum gap between requests. Notion allows ~3 req/s per integration; 340 ms keeps under it. */
  minIntervalMs?: number;
  maxRetries?: number;
}

const QUERY_MAX_PAGES = 50;
const LIST_MAX_PAGES = 20;
const defaultSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A thin client for the Notion API. Plain class (no Nest decorators) so `notion-check.cli.ts`
 * can build one without the app. Every call is throttled; a 429 waits `Retry-After` and retries.
 */
export class NotionClient {
  private readonly logger = new Logger(NotionClient.name);
  private readonly token: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private nextSlot = 0;

  constructor(opts: NotionClientOptions = {}) {
    this.token = opts.token?.trim() || null;
    this.fetchImpl = opts.fetchImpl ?? ((input: any, init?: any): Promise<Response> => fetch(input, init));
    this.sleep = opts.sleep ?? defaultSleep;
    this.minIntervalMs = opts.minIntervalMs ?? 340;
    this.maxRetries = opts.maxRetries ?? 3;
  }

  get configured(): boolean {
    return !!this.token;
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const wait = this.nextSlot - now;
    this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
    if (wait > 0) await this.sleep(wait);
  }

  async request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, init?: { form?: FormData }): Promise<T> {
    if (!this.token) throw new NotionApiError(0, 'not_configured', 'NOTION_API_TOKEN is not set.');
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      const headers: Record<string, string> = { Authorization: `Bearer ${this.token}`, 'Notion-Version': NOTION_VERSION };
      // Multipart: let fetch write the boundary.
      if (!init?.form) headers['Content-Type'] = 'application/json';
      let res: Response;
      try {
        res = await this.fetchImpl(`${NOTION_API_BASE}${path}`, {
          method,
          headers,
          body: init?.form ?? (body === undefined ? undefined : JSON.stringify(body))
        });
      } catch (err: any) {
        throw new NotionApiError(0, 'network', `Could not reach Notion: ${err?.message ?? err}`);
      }
      if (res.status === 429 && attempt < this.maxRetries) {
        const seconds = Number(res.headers.get('Retry-After'));
        await this.sleep((Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000);
        continue;
      }
      const text = await res.text();
      let json: any = {};
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = { message: text.slice(0, 300) };
        }
      }
      if (!res.ok) throw new NotionApiError(res.status, String(json?.code ?? 'error'), String(json?.message ?? `Notion returned ${res.status}`));
      return json as T;
    }
  }

  /** `POST /v1/data_sources/{id}/query`, every page (capped at 50 × 100 rows). */
  async queryAll(dataSourceId: string, body: Record<string, unknown> = {}): Promise<any[]> {
    const out: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < QUERY_MAX_PAGES; page++) {
      const res = await this.request('POST', `/data_sources/${dataSourceId}/query`, { ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
      out.push(...(res?.results ?? []));
      if (!res?.has_more || !res?.next_cursor) break;
      cursor = res.next_cursor;
      if (page === QUERY_MAX_PAGES - 1) this.logger.warn(`Notion query on ${dataSourceId} stopped at ${QUERY_MAX_PAGES} pages (${out.length} rows); the list is truncated.`);
    }
    return out;
  }

  private async listAll(pathWithQuery: string): Promise<any[]> {
    const out: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIST_MAX_PAGES; page++) {
      const sep = pathWithQuery.includes('?') ? '&' : '?';
      const res = await this.request('GET', `${pathWithQuery}${sep}page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`);
      out.push(...(res?.results ?? []));
      if (!res?.has_more || !res?.next_cursor) break;
      cursor = res.next_cursor;
      if (page === LIST_MAX_PAGES - 1) this.logger.warn(`Notion list ${pathWithQuery.split('?')[0]} stopped at ${LIST_MAX_PAGES} pages (${out.length} items); the list is truncated.`);
    }
    return out;
  }

  getMe(): Promise<any> {
    return this.request('GET', '/users/me');
  }
  getDataSource(id: string): Promise<any> {
    return this.request('GET', `/data_sources/${encodeURIComponent(id)}`);
  }
  getPage(id: string): Promise<any> {
    return this.request('GET', `/pages/${encodeURIComponent(id)}`);
  }
  listBlockChildren(blockId: string): Promise<any[]> {
    return this.listAll(`/blocks/${encodeURIComponent(blockId)}/children`);
  }
  listComments(pageId: string): Promise<any[]> {
    return this.listAll(`/comments?block_id=${encodeURIComponent(pageId)}`);
  }
  createPage(body: unknown): Promise<any> {
    return this.request('POST', '/pages', body);
  }
  updatePage(id: string, body: unknown): Promise<any> {
    return this.request('PATCH', `/pages/${encodeURIComponent(id)}`, body);
  }
  createComment(body: unknown): Promise<any> {
    return this.request('POST', '/comments', body);
  }

  /** Single-part upload (≤ 20 MB). Attach the returned id within an hour. */
  async uploadFile(filename: string, contentType: string, bytes: Uint8Array): Promise<string> {
    const created = await this.request<{ id: string }>('POST', '/file_uploads', { mode: 'single_part', filename, content_type: contentType });
    const form = new FormData();
    form.append('file', new Blob([bytes as unknown as BlobPart], { type: contentType }), filename);
    await this.request('POST', `/file_uploads/${created.id}/send`, undefined, { form });
    return created.id;
  }
}
