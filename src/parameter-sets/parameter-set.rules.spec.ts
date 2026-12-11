import { BadRequestException } from '@nestjs/common';
import { crossSetParameterIdError, normalizeSetName, normalizeSetParameters } from './parameter-set.rules';
import { effectiveParameters, setsByIdMap } from '../services/effective-parameters';

describe('normalizeSetName', () => {
  it('trims', () => expect(normalizeSetName('  Buffers ')).toBe('Buffers'));
  it('rejects blank', () => expect(() => normalizeSetName('  ')).toThrow('A parameter set needs a name.'));
  it('rejects ";" — the operations sheet separates set names with it (Review Focus 4)', () => {
    expect(() => normalizeSetName('Buffers; salts')).toThrow(BadRequestException);
    expect(() => normalizeSetName('Buffers; salts')).toThrow(/cannot contain ";"/);
  });
});

describe('normalizeSetParameters', () => {
  it('refuses a new Table with no columns and no staff template (table-upload rule 12)', () => {
    expect(() => normalizeSetParameters([{ id: 'plate', name: 'Plate map', type: 'table' }])).toThrow('Parameter “Plate map”: a Table needs at least one column.');
    expect(() => normalizeSetParameters([{ id: 'plate', name: 'Plate map', type: 'table' }])).toThrow(BadRequestException);
  });
  it('lets a stored unconfigured Table through an unrelated edit, and refuses the edit that unconfigures one', () => {
    const bare = { id: 'plate', name: 'Plate map', type: 'sampleSheet' };
    expect(normalizeSetParameters([{ ...bare, type: 'table', required: true }], [bare])).toEqual([{ ...bare, type: 'table', required: true }]);
    const configured = { ...bare, tableData: { columns: [{ header: 'A', field: 'a' }] } };
    expect(() => normalizeSetParameters([bare], [configured])).toThrow('Parameter “Plate map”: a Table needs at least one column.');
  });
  it('strips paramGroupId and provenance keys', () => {
    expect(normalizeSetParameters([{ id: 'a', name: 'A', paramGroupId: 'g', fromParameterSetId: 'x', fromParameterSetName: 'y' }])).toEqual([{ id: 'a', name: 'A' }]);
  });
  it('keeps a samples-spreadsheet template, and the operation using the set gets it', () => {
    const templateFile = { key: 'sample-sheet-templates/abc.xlsx', filename: 'blank.xlsx' };
    const parameters = normalizeSetParameters([{ id: 'sheet', type: 'sampleSheet', templateFile }]);
    expect(parameters).toEqual([{ id: 'sheet', type: 'sampleSheet', templateFile }]);
    const set = { _id: 'set-1', name: 'Samples', parameters };
    expect(effectiveParameters({ parameters: [], parameterSetIds: ['set-1'] }, setsByIdMap([set]))[0]).toMatchObject({ id: 'sheet', type: 'sampleSheet', templateFile });
  });
  it('rejects a non-list', () => expect(() => normalizeSetParameters({})).toThrow('parameters must be a list.'));
  it('rejects a parameter without an id', () => expect(() => normalizeSetParameters([{ name: 'A' }])).toThrow('Parameter 1 has no id.'));
  it('rejects a duplicated id', () => expect(() => normalizeSetParameters([{ id: 'a' }, { id: 'a' }])).toThrow('Parameter id "a" appears twice in this set.'));
  it('rejects an unparseable validation', () =>
    expect(() => normalizeSetParameters([{ id: 'n', name: 'Cycles', type: 'number', validation: '>0 || <5' }])).toThrow('Parameter “Cycles”: “||” is not supported — join rules with &&.'));
  it('rejects checkboxes on a dropdown that does not allow multiple values', () =>
    expect(() => normalizeSetParameters([{ id: 'd', name: 'Type', type: 'dropdown', display: 'checkboxes' }])).toThrow('Parameter “Type”: “checkboxes” needs a dropdown that allows multiple values.'));
  it('keeps a good validation and display', () => {
    const parameters = [
      { id: 'n', name: 'Cycles', type: 'number', validation: '>0' },
      { id: 'd', name: 'Type', type: 'dropdown', allowMultipleValues: true, display: 'checkboxes' }
    ];
    expect(normalizeSetParameters(parameters)).toEqual(parameters);
  });
  it('keeps a well-formed “show only if” (show-only-if rule 34)', () => {
    const parameters = [
      { id: 'sample', name: 'Sample Type', type: 'dropdown', options: [{ id: 'bact', name: 'Bacteria' }] },
      { id: 'kit', name: 'Kit', type: 'string', showIf: { all: [{ parameterId: 'sample', op: 'eq', optionIds: ['bact'] }] } }
    ];
    expect(normalizeSetParameters(parameters)).toEqual(parameters);
  });
  it('rejects a malformed “show only if”', () =>
    expect(() => normalizeSetParameters([{ id: 'kit', name: 'Kit', showIf: { all: [] } }])).toThrow('Parameter “Kit”: “Show only if” is not a valid condition (“all” needs at least one condition).'));
  it('rejects a parameter whose condition refers to itself', () =>
    expect(() => normalizeSetParameters([{ id: 'kit', name: 'Kit', showIf: { parameterId: 'kit', op: 'eq', value: 'x' } }])).toThrow(
      'Parameter “Kit”: “Show only if” cannot refer to the parameter itself.'
    ));
  it('rejects a loop within the set, whichever member comes first', () => {
    const a = { id: 'a', name: 'A', showIf: { parameterId: 'b', op: 'eq', value: 'x' } };
    const b = { id: 'b', name: 'B', showIf: { parameterId: 'a', op: 'eq', value: 'x' } };
    expect(() => normalizeSetParameters([a, b])).toThrow('Parameter “A”: “Show only if” forms a loop with another parameter’s condition.');
  });
});

it('refuses a set parameter whose screening flag breaks the rules (biosecurity-update)', () => {
  expect(() => normalizeSetParameters([{ id: 'n', name: 'Cycles', type: 'number', screening: true }])).toThrow(
    'Parameter “Cycles”: Only Text, Table and File Upload parameters can require screening.'
  );
});

describe('crossSetParameterIdError (pins 6, 7)', () => {
  const gel = { name: 'Gel', parameters: [{ id: 'ladder' }, { id: 'stain' }] };
  const message = 'Parameter id "ladder" is already used by the set "Gel". Parameter ids must be unique across all parameter sets.';

  it('refuses an id another set has, naming that set', () => {
    expect(crossSetParameterIdError([{ id: 'moclo_ladder' }, { id: 'ladder' }], new Set(), [gel])).toBe(message);
  });

  it('accepts an id this set already stored, even when another set shares it (grandfathered)', () => {
    expect(crossSetParameterIdError([{ id: 'ladder' }], new Set(['ladder']), [gel])).toBeNull();
  });

  it('accepts ids no other set has', () => {
    expect(crossSetParameterIdError([{ id: 'moclo_ladder' }], new Set(), [gel, { name: 'Empty' }])).toBeNull();
  });
});
