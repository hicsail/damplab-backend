/** A report's areas. Reports filed before multi-select Area hold one `area` string; no backfill, so coerce on read (A1). */
export const reportAreas = (r: { areas?: string[] | null; area?: string | null }): string[] => (r.areas?.length ? r.areas : r.area ? [r.area] : []);
