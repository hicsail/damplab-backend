import { reportAreas } from './bug-report-areas';

describe('reportAreas (A1: legacy area coerced on read)', () => {
  it('prefers areas', () => expect(reportAreas({ areas: ['Jobs', 'Catalog'], area: 'Old' })).toEqual(['Jobs', 'Catalog']));
  it('wraps a legacy single area', () => expect(reportAreas({ area: 'Invoicing' })).toEqual(['Invoicing']));
  it('is empty when neither is set', () => {
    expect(reportAreas({})).toEqual([]);
    expect(reportAreas({ area: '' })).toEqual([]);
    expect(reportAreas({ areas: [] })).toEqual([]);
  });
});
