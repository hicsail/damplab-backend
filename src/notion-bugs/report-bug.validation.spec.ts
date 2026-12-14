import { BadRequestException } from '@nestjs/common';
import { BugSeverity } from '../bug-report/bug-report.model';
import { BugType } from './notion-bugs.enums';
import { normalizeReportInput } from './report-bug.validation';

const options = { areas: ['Invoicing', 'Jobs'], subAreas: ['Invoice', 'Pricing'] };
const base = {
  type: BugType.BUG,
  name: '  Total wrong  ',
  importance: BugSeverity.MAJOR,
  areas: ['Invoicing', 'Invoicing'],
  subAreas: ['Invoice', 'Invoice'],
  details: { summary: ' Off by $1 ', stepsToReproduce: '1. Open', expected: '', actual: 'x', proposedIdea: 'nope', otherNotes: null },
  canvasUrl: 'https://canvas.damplab.org/jobs/1',
  canvasVersion: 'v0.10.0',
  userAgent: 'UA'
};

describe('normalizeReportInput (R2)', () => {
  it('trims, dedupes and keeps only the Bug sections for a bug', () => {
    expect(normalizeReportInput(base, options)).toEqual({
      type: BugType.BUG,
      name: 'Total wrong',
      importance: BugSeverity.MAJOR,
      areas: ['Invoicing'],
      subAreas: ['Invoice'],
      details: { summary: 'Off by $1', stepsToReproduce: '1. Open', actual: 'x' },
      hasWorkaround: false,
      canvasUrl: 'https://canvas.damplab.org/jobs/1',
      canvasVersion: 'v0.10.0',
      userAgent: 'UA'
    });
  });
  it('keeps only the Feature sections for a feature', () => {
    expect(normalizeReportInput({ ...base, type: BugType.FEATURE }, options).details).toEqual({ summary: 'Off by $1', proposedIdea: 'nope' });
  });
  it('keeps the Workaround flag and text for a bug (A9)', () => {
    const out = normalizeReportInput({ ...base, hasWorkaround: true, details: { ...base.details, workaround: ' Reload the page ' } } as any, options);
    expect(out.hasWorkaround).toBe(true);
    expect(out.details.workaround).toBe('Reload the page');
  });
  it('drops both Workaround fields for a feature, whatever the client sent (A9)', () => {
    const out = normalizeReportInput({ ...base, type: BugType.FEATURE, hasWorkaround: true, details: { ...base.details, workaround: 'sneaky' } } as any, options);
    expect(out.hasWorkaround).toBeUndefined();
    expect(out.details).toEqual({ summary: 'Off by $1', proposedIdea: 'nope' });
  });
  it('drops the Workaround text for a bug unless the box is ticked (A11)', () => {
    const withText = { ...base, details: { ...base.details, workaround: 'Reload' } } as any;
    for (const hasWorkaround of [false, undefined, null]) {
      const out = normalizeReportInput({ ...withText, hasWorkaround }, options);
      expect(out.hasWorkaround).toBe(false);
      expect(out.details.workaround).toBeUndefined();
    }
  });
  it('drops an over-long Workaround text when the box is not ticked, instead of refusing (F50)', () => {
    const long = { ...base, details: { ...base.details, workaround: 'x'.repeat(10001) } } as any;
    for (const hasWorkaround of [false, undefined]) {
      expect(normalizeReportInput({ ...long, hasWorkaround }, options).details.workaround).toBeUndefined();
    }
    expect(() => normalizeReportInput({ ...long, hasWorkaround: true }, options)).toThrow(BadRequestException);
  });
  it('refuses Type Other (A13)', () => {
    expect(() => normalizeReportInput({ ...base, type: BugType.OTHER } as any, options)).toThrow('Type must be Bug or Feature.');
  });
  it('limits the Workaround text like the other detail fields (A9)', () => {
    expect(() => normalizeReportInput({ ...base, hasWorkaround: true, details: { ...base.details, workaround: 'x'.repeat(10001) } } as any, options)).toThrow(BadRequestException);
  });
  it.each([
    ['an empty name', { name: '   ' }, 'Name is required.'],
    ['a long name', { name: 'x'.repeat(121) }, 'Name must be 120 characters or fewer.'],
    ['no summary', { details: { summary: ' ' } }, 'Brief summary is required.'],
    ['no area', { areas: [] }, 'Pick at least one area.'],
    ['only blank areas', { areas: [' '] }, 'Pick at least one area.'],
    ['an unknown area', { areas: ['Invoicing', 'Nope'] }, 'Unknown area: Nope.'],
    ['an unknown sub-area', { subAreas: ['Nope'] }, 'Unknown sub-area: Nope.'],
    ['a non-URL link', { canvasUrl: 'javascript:alert(1)' }, 'Canvas Link/URL must be a web address.']
  ])('refuses %s', (_label, patch, message) => {
    expect(() => normalizeReportInput({ ...base, ...(patch as any) }, options)).toThrow(new BadRequestException(message));
  });
  it('caps the link at 2000 characters, the Notion URL limit (F7)', () => {
    const long = `https://canvas.damplab.org/?q=${'a'.repeat(2000)}`;
    expect(() => normalizeReportInput({ ...base, canvasUrl: long }, options)).toThrow(new BadRequestException('Canvas Link/URL must be 2000 characters or fewer.'));
    const ok = `https://canvas.damplab.org/${'a'.repeat(1970)}`;
    expect(normalizeReportInput({ ...base, canvasUrl: ok }, options).canvasUrl).toBe(ok);
  });
  it('with only fallback options, accepts any non-empty areas and sub-areas but still needs one area (F14)', () => {
    const lenient = { ...options, lenient: true };
    const out = normalizeReportInput({ ...base, areas: ['Brand new', 'Other new'], subAreas: ['Also new'] }, lenient);
    expect(out).toMatchObject({ areas: ['Brand new', 'Other new'], subAreas: ['Also new'] });
    expect(() => normalizeReportInput({ ...base, areas: [' '] }, lenient)).toThrow(BadRequestException);
  });
  it('accepts no link at all', () => {
    expect(normalizeReportInput({ ...base, canvasUrl: '' }, options).canvasUrl).toBeNull();
  });
});
