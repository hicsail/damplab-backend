import { firstFreeId, idFromName, setParameterBaseId } from './parameter-id.util';

describe('parameter id naming (rule 1)', () => {
  it('slugs like the UI: trimmed, lower-case, whitespace runs to "_"', () => {
    expect(idFromName('  Gel  Ladder ')).toBe('gel_ladder');
    expect(idFromName('Volume (mL)')).toBe('volume_(ml)');
  });

  it('a set parameter starts from "<set name>_<parameter name>"', () => {
    expect(setParameterBaseId('MoClo', 'Ladder')).toBe('moclo_ladder');
    expect(setParameterBaseId(' Gel Electrophoresis ', ' DNA Ladder ')).toBe('gel_electrophoresis_dna_ladder');
    expect(setParameterBaseId('Blood (New)', 'Instrument')).toBe('blood_(new)_instrument');
  });

  it('counts on with _2, _3… past taken ids', () => {
    expect(firstFreeId('moclo_ladder', new Set())).toBe('moclo_ladder');
    expect(firstFreeId('moclo_ladder', new Set(['moclo_ladder', 'moclo_ladder_2']))).toBe('moclo_ladder_3');
  });
});
