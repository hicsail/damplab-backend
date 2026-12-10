import { ScreeningRunSequenceService } from './screening-run-sequence.service';
import { ScreeningRunSequenceTextSchema } from './screening-run-sequence.model';

const RUN = '65a1b2c3d4e5f60718293a4c';
const JOB = '65a1b2c3d4e5f60718293a4b';

const chain = <T>(value: T): any => {
  const q: any = { exec: jest.fn(async () => value) };
  q.sort = jest.fn(() => q);
  return q;
};

describe('ScreeningRunSequenceService', () => {
  it('keeps one document per sequence, in order, with the text normalized as sent', async () => {
    const model: any = { insertMany: jest.fn(async () => []) };
    await new ScreeningRunSequenceService(model).keep(RUN, JOB, [
      { name: 'a', seq: ' atg cc\n' },
      { name: 'b', seq: 'GGGG' }
    ]);
    expect(model.insertMany).toHaveBeenCalledTimes(1);
    expect(model.insertMany.mock.calls[0][0]).toEqual([
      expect.objectContaining({ jobId: JOB, name: 'a', sequence: 'ATGCC', position: 0 }),
      expect.objectContaining({ jobId: JOB, name: 'b', sequence: 'GGGG', position: 1 })
    ]);
    expect(String(model.insertMany.mock.calls[0][0][0].runId)).toBe(RUN);
  });

  it('writes nothing for a screen with no targets', async () => {
    const model: any = { insertMany: jest.fn() };
    await new ScreeningRunSequenceService(model).keep(RUN, JOB, []);
    expect(model.insertMany).not.toHaveBeenCalled();
  });

  it('reads a run’s texts in the order they were screened; an invalid id reads nothing', async () => {
    const found = chain([{ name: 'a' }]);
    const model: any = { find: jest.fn(() => found) };
    const svc = new ScreeningRunSequenceService(model);
    await expect(svc.findForRun(RUN)).resolves.toEqual([{ name: 'a' }]);
    expect(found.sort).toHaveBeenCalledWith({ position: 1 });
    model.find.mockClear();
    await expect(svc.findForRun('nope')).resolves.toEqual([]);
    expect(model.find).not.toHaveBeenCalled();
  });

  it('indexes by run', () => {
    expect(ScreeningRunSequenceTextSchema.indexes()).toContainEqual([{ runId: 1 }, expect.anything()]);
  });
});
