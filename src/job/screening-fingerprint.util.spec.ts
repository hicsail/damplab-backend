import { TABLE_PARAM_TYPE } from '../workflow/utils/sample-sheet.util';
import {
  computeAnswersFingerprint,
  computeScreeningFingerprint,
  FlaggedAnswer,
  flaggedAnswerOf,
  flaggedAnswerValue,
  nodeFlaggedAnswers,
  runFingerprintMatches,
  screeningCustomerDetails
} from './screening-fingerprint.util';

const customer = { name: 'Ada', company: 'BU', email: 'a@bu.edu' };
const insert: FlaggedAnswer = { nodeId: 'n1', paramId: 'insert', values: ['ATGC'] };
const vector: FlaggedAnswer = { nodeId: 'n2', paramId: 'vector', values: ['GGCC'] };

describe('screening fingerprint', () => {
  it('is a sha-256 hex digest and stable across calls', () => {
    expect(computeScreeningFingerprint([insert], customer)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeScreeningFingerprint([insert], customer)).toBe(computeScreeningFingerprint([insert], customer));
  });
  it('does not depend on answer order', () => {
    expect(computeScreeningFingerprint([insert, vector], customer)).toBe(computeScreeningFingerprint([vector, insert], customer));
  });
  it('changes with a value, a node, a parameter and each customer detail', () => {
    const base = computeScreeningFingerprint([insert], customer);
    expect(computeScreeningFingerprint([{ ...insert, values: ['TTTT'] }], customer)).not.toBe(base);
    expect(computeScreeningFingerprint([{ ...insert, nodeId: 'n9' }], customer)).not.toBe(base);
    expect(computeScreeningFingerprint([{ ...insert, paramId: 'p9' }], customer)).not.toBe(base);
    for (const change of [{ name: 'Bo' }, { company: 'MIT' }, { email: 'b@bu.edu' }]) {
      expect(computeScreeningFingerprint([insert], { ...customer, ...change })).not.toBe(base);
    }
  });
  it('covers the Table screening columns: order and blanks do not matter, membership does', () => {
    const table: FlaggedAnswer = { nodeId: 'n3', paramId: 'plate', values: [{ key: 'k', filename: 'f.csv' }], screeningFields: ['insert', 'vector'] };
    const base = computeScreeningFingerprint([table], customer);
    expect(computeScreeningFingerprint([{ ...table, screeningFields: ['vector', ' insert ', 'insert', ''] }], customer)).toBe(base);
    expect(computeScreeningFingerprint([{ ...table, screeningFields: ['insert'] }], customer)).not.toBe(base);
    expect(computeScreeningFingerprint([{ ...table, screeningFields: ['insert', 'vector', 'primer'] }], customer)).not.toBe(base);
  });
  it('flaggedAnswerValue: Text is the trimmed strings; blank is no value', () => {
    expect(flaggedAnswerValue('string', '  ATGC ')).toEqual(['ATGC']);
    expect(flaggedAnswerValue('string', ['A', ' ', 'B'])).toEqual(['A', 'B']);
    expect(flaggedAnswerValue('string', '   ')).toEqual([]);
    expect(flaggedAnswerValue('string', undefined)).toEqual([]);
  });
  it('flaggedAnswerValue: Table is file key and filename, never the contents', () => {
    const file = { key: 'workflow-parameters/u/a.csv', filename: 'a.csv', size: 10 };
    expect(flaggedAnswerValue(TABLE_PARAM_TYPE, file)).toEqual([{ key: 'workflow-parameters/u/a.csv', filename: 'a.csv' }]);
    expect(flaggedAnswerValue(TABLE_PARAM_TYPE, [file, null, ''])).toHaveLength(1);
    expect(flaggedAnswerValue(TABLE_PARAM_TYPE, null)).toEqual([]);
  });
  it('a replaced table file changes the answer', () => {
    expect(flaggedAnswerValue(TABLE_PARAM_TYPE, { key: 'workflow-parameters/u/b.csv', filename: 'a.csv' })).not.toEqual(
      flaggedAnswerValue(TABLE_PARAM_TYPE, { key: 'workflow-parameters/u/a.csv', filename: 'a.csv' })
    );
  });
  it('screeningCustomerDetails falls back name → username → email', () => {
    expect(screeningCustomerDetails({ clientDisplayName: 'Ada', username: 'u', email: 'e@x', institute: 'BU' }).name).toBe('Ada');
    expect(screeningCustomerDetails({ clientDisplayName: ' ', username: 'u', email: 'e@x', institute: 'BU' }).name).toBe('u');
    expect(screeningCustomerDetails({ username: '', email: 'e@x', institute: 'BU' }).name).toBe('e@x');
    expect(screeningCustomerDetails({ email: 'e@x', institute: ' BU ' })).toEqual({ name: 'e@x', company: 'BU', email: 'e@x' });
  });
});

describe('fingerprint versions (biosecurity-evaluate-and-tweak behaviour 6)', () => {
  const answers = [{ nodeId: 'n1', paramId: 'insert', values: ['ATGC'] }];
  const ada = { name: 'Ada', company: 'BU', email: 'a@bu.edu' };

  it('keeps the legacy fingerprint byte for byte', () => {
    expect(computeScreeningFingerprint(answers, ada)).toBe('50ba5c78f73e486f54f85e12706711af9c8513b5c8779ded4e4ae6895715e900');
  });

  it('the answers fingerprint changes with the answers and differs from the legacy one', () => {
    expect(computeAnswersFingerprint(answers)).not.toBe(computeScreeningFingerprint(answers, ada));
    expect(computeAnswersFingerprint([{ ...answers[0], values: ['ATGG'] }])).not.toBe(computeAnswersFingerprint(answers));
    expect(computeAnswersFingerprint([{ nodeId: 'n2', paramId: 'b', values: ['x'] }, ...answers])).toBe(computeAnswersFingerprint([...answers, { nodeId: 'n2', paramId: 'b', values: ['x'] }]));
  });

  it('compares a version-2 run with the answers fingerprint and any older run with the legacy one', () => {
    const current = { legacy: 'L', answers: 'A' };
    expect(runFingerprintMatches({ fingerprint: 'A', fingerprintVersion: 2 }, current)).toBe(true);
    expect(runFingerprintMatches({ fingerprint: 'L', fingerprintVersion: 2 }, current)).toBe(false);
    expect(runFingerprintMatches({ fingerprint: 'L' }, current)).toBe(true);
    expect(runFingerprintMatches({ fingerprint: 'L', fingerprintVersion: null }, current)).toBe(true);
    expect(runFingerprintMatches({ fingerprint: 'A' }, current)).toBe(false);
    expect(runFingerprintMatches({ fingerprint: null, fingerprintVersion: 2 }, current)).toBe(false);
  });
});

describe('nodeFlaggedAnswers (shared with the parameter-id migration)', () => {
  const flagged = { id: 'insert', name: 'Insert', type: 'string', screening: true };
  it('collects each flagged parameter that has a value, in parameter order', () => {
    const params = [{ id: 'notes', type: 'string' }, flagged, { id: 'empty', type: 'string', screening: true }];
    const answers = nodeFlaggedAnswers('rf1', params, [
      { id: 'insert', value: ' ATGC ' },
      { id: 'notes', value: 'x' },
      { id: 'empty', value: '' }
    ]);
    expect(answers).toEqual([{ nodeId: 'rf1', paramId: 'insert', values: ['ATGC'], screeningFields: [] }]);
  });
  it('flaggedAnswerOf is null for no value, and a Table carries its screening columns', () => {
    expect(flaggedAnswerOf('rf1', flagged, undefined)).toBeNull();
    const table = { id: 'plate', type: 'table', screeningFields: [' seq ', 'name', 'seq'] };
    expect(flaggedAnswerOf('rf1', table, { key: 'k', filename: 'p.xlsx' })).toEqual({
      nodeId: 'rf1',
      paramId: 'plate',
      values: [{ key: 'k', filename: 'p.xlsx' }],
      screeningFields: ['name', 'seq']
    });
  });
});
