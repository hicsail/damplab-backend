import { ScreeningAcceptanceService } from './screening-acceptance.service';
import { ScreeningAcceptanceSchema } from './screening-acceptance.model';

const JOB = '65a1b2c3d4e5f60718293a4b';

const chain = <T>(value: T): any => {
  const q: any = { exec: jest.fn(async () => value) };
  q.sort = jest.fn(() => q);
  q.lean = jest.fn(() => q);
  return q;
};

const record: any = {
  jobId: JOB,
  operationId: 'op-1',
  acceptedAt: new Date('2026-12-08T10:00:00Z'),
  acceptedByName: 'Staff',
  acceptedJobVersionNumber: 2,
  overridden: false,
  gateState: 'CLEAR',
  gateMessage: null,
  screen: null,
  kyc: null
};

describe('ScreeningAcceptanceService', () => {
  it('createIdempotent writes the record', async () => {
    const model: any = { create: jest.fn(async (doc: any) => ({ _id: 'a1', ...doc })), findOne: jest.fn() };
    await expect(new ScreeningAcceptanceService(model).createIdempotent(record)).resolves.toMatchObject({ _id: 'a1', operationId: 'op-1' });
    expect(model.findOne).not.toHaveBeenCalled();
  });

  it('a duplicate operationId returns the row that is already there', async () => {
    const existing = { _id: 'a0', operationId: 'op-1' };
    const model: any = {
      create: jest.fn(async () => {
        throw Object.assign(new Error('dup'), { code: 11000 });
      }),
      findOne: jest.fn(() => chain(existing))
    };
    await expect(new ScreeningAcceptanceService(model).createIdempotent(record)).resolves.toBe(existing);
    expect(model.findOne).toHaveBeenCalledWith({ operationId: 'op-1' });
  });

  it('any other error propagates', async () => {
    const model: any = {
      create: jest.fn(async () => {
        throw new Error('db down');
      }),
      findOne: jest.fn()
    };
    await expect(new ScreeningAcceptanceService(model).createIdempotent(record)).rejects.toThrow('db down');
  });

  it('findForJob is newest first, and an invalid id finds nothing without a query', async () => {
    const found = chain([{ _id: 'a2' }, { _id: 'a1' }]);
    const model: any = { find: jest.fn(() => found) };
    const svc = new ScreeningAcceptanceService(model);
    await expect(svc.findForJob(JOB)).resolves.toEqual([{ _id: 'a2' }, { _id: 'a1' }]);
    expect(model.find).toHaveBeenCalledWith({ jobId: JOB });
    expect(found.sort).toHaveBeenCalledWith({ acceptedAt: -1 });
    model.find.mockClear();
    await expect(svc.findForJob('nope')).resolves.toEqual([]);
    expect(model.find).not.toHaveBeenCalled();
  });

  it('has a unique operationId index and a job index, newest first', () => {
    const indexes = ScreeningAcceptanceSchema.indexes();
    expect(indexes).toContainEqual([{ operationId: 1 }, expect.objectContaining({ unique: true })]);
    expect(indexes).toContainEqual([{ jobId: 1, acceptedAt: -1 }, expect.anything()]);
  });
});
