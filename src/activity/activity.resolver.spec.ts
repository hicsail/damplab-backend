import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ActivityResolver } from './activity.resolver';
import { Role } from '../auth/roles/roles.enum';

const job = { _id: 'job-1', sub: 'owner-sub', email: 'owner@x.org', memberEmails: ['member@x.org'] };
const user = (sub: string, email: string, roles: string[] = []): any => ({ sub, email, preferred_username: sub, realm_access: { roles } });

function harness(): { resolver: ActivityResolver; activity: any } {
  const activity: any = { listEventsForJob: jest.fn(async () => [{ message: 'e' }]), listEvents: jest.fn(async () => [{ message: 'e' }]) };
  const jobService: any = { findById: jest.fn(async (id: string) => (id === 'job-1' ? job : null)) };
  return { resolver: new ActivityResolver(activity, jobService), activity };
}

describe('ActivityResolver.jobActivityTimeline — scoped to the job', () => {
  it('lets a member and a jobs:view-all holder read it', async () => {
    const { resolver } = harness();
    await expect(resolver.jobActivityTimeline('job-1', null, null, null, user('m', 'member@x.org'))).resolves.toHaveLength(1);
    await expect(resolver.jobActivityTimeline('job-1', null, null, null, user('t', 't@bu.edu', [Role.Technician]))).resolves.toHaveLength(1);
  });

  it('refuses a stranger and 404s on a missing job', async () => {
    const { resolver, activity } = harness();
    await expect(resolver.jobActivityTimeline('job-1', null, null, null, user('x', 'x@x.org'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(resolver.jobActivityTimeline('nope', null, null, null, user('m', 'member@x.org'))).rejects.toBeInstanceOf(NotFoundException);
    expect(activity.listEventsForJob).not.toHaveBeenCalled();
  });
});

describe('ActivityResolver.jobActivityTimeline: staff-only events and legacy override rows (A2)', () => {
  const legacy = { message: 'Job review decision: Accepted with screening override', jobId: 'job-1' };
  const other = { message: 'Job submitted' };

  it('asks for staff-only events only on behalf of a jobs:view-all holder', async () => {
    const { resolver, activity } = harness();
    await resolver.jobActivityTimeline('job-1', null, null, null, user('m', 'member@x.org'));
    expect(activity.listEventsForJob).toHaveBeenLastCalledWith(expect.objectContaining({ includeStaffOnly: false }));
    await resolver.jobActivityTimeline('job-1', null, null, null, user('t', 't@bu.edu', [Role.Technician]));
    expect(activity.listEventsForJob).toHaveBeenLastCalledWith(expect.objectContaining({ includeStaffOnly: true }));
  });

  it('reads a legacy override message as Accepted for a member, on a copy, and raw for view-all', async () => {
    const { resolver, activity } = harness();
    activity.listEventsForJob.mockResolvedValue([legacy, other]);
    const asMember = await resolver.jobActivityTimeline('job-1', null, null, null, user('m', 'member@x.org'));
    expect(asMember.map((e) => e.message)).toEqual(['Job review decision: Accepted', 'Job submitted']);
    expect(legacy.message).toBe('Job review decision: Accepted with screening override');
    const asStaff = await resolver.jobActivityTimeline('job-1', null, null, null, user('t', 't@bu.edu', [Role.Technician]));
    expect(asStaff.map((e) => e.message)).toEqual(['Job review decision: Accepted with screening override', 'Job submitted']);
  });
});

describe('ActivityResolver.activityEvents: the lab-status TV feed (F25)', () => {
  it('reads a legacy override message as Accepted, on a copy', async () => {
    const { resolver, activity } = harness();
    const legacy = { message: 'Job review decision: Accepted with screening override', jobId: 'job-1' };
    activity.listEvents.mockResolvedValue([legacy, { message: 'Job submitted' }]);

    const events = await resolver.activityEvents(10, null);

    expect(events.map((e) => e.message)).toEqual(['Job review decision: Accepted', 'Job submitted']);
    expect(legacy.message).toBe('Job review decision: Accepted with screening override');
  });
});
