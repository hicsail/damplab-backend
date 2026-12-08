import { KycCheckService } from './kyc-check.service';
import { KycCheckSchema } from './kyc-check.model';

const chain = <T>(value: T): any => {
  const q: any = { exec: jest.fn(async () => value) };
  q.sort = jest.fn(() => q);
  return q;
};

describe('KycCheckService (biosecurity-evaluate-and-tweak)', () => {
  it('create stores the check and returns it', async () => {
    const model: any = { create: jest.fn(async (doc: any) => ({ _id: 'k1', ...doc })) };
    const created = await new KycCheckService(model).create({ jobId: 'j1', customerEmail: 'a@bu.edu', status: 'PASSED', startedAt: new Date() } as any);
    expect(model.create).toHaveBeenCalledTimes(1);
    expect(created).toMatchObject({ _id: 'k1', customerEmail: 'a@bu.edu' });
  });

  it('update sets only the fields given', async () => {
    const model: any = { updateOne: jest.fn(() => chain({ acknowledged: true })) };
    await new KycCheckService(model).update('k1', { detail: 'boom' });
    expect(model.updateOne).toHaveBeenCalledWith({ _id: 'k1' }, { $set: { detail: 'boom' } });
  });

  it('update with an empty patch makes no database call (an empty $set errors in Mongo)', async () => {
    const model: any = { updateOne: jest.fn() };
    await new KycCheckService(model).update('k1', {});
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('findNewestForEmail reads the newest check for that email', async () => {
    const q = chain({ _id: 'k2' });
    const model: any = { findOne: jest.fn(() => q) };
    await expect(new KycCheckService(model).findNewestForEmail('a@bu.edu')).resolves.toEqual({ _id: 'k2' });
    expect(model.findOne).toHaveBeenCalledWith({ customerEmail: 'a@bu.edu' });
    expect(q.sort).toHaveBeenCalledWith({ startedAt: -1 });
  });

  it('findNewestForEmail never matches a blank email (Review Focus 1)', async () => {
    const model: any = { findOne: jest.fn() };
    await expect(new KycCheckService(model).findNewestForEmail('')).resolves.toBeNull();
    expect(model.findOne).not.toHaveBeenCalled();
  });

  it('indexes the effective-KYC lookup and the per-job history', () => {
    const fields = KycCheckSchema.indexes().map(([f]) => f);
    expect(fields).toEqual(
      expect.arrayContaining([
        { customerEmail: 1, startedAt: -1 },
        { jobId: 1, startedAt: -1 }
      ])
    );
  });
});
