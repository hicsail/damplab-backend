import { User } from '../auth/user.interface';
import { SowServiceLineFieldsResolver, SowVersionInputsFieldsResolver, SowVersionServiceLineFieldsResolver } from './sow-line-fields.resolver';

const as = (role: string): User => ({ sub: role, realm_access: { roles: [role] } } as unknown as User);
const edited = { serviceId: 's1', name: 'PCR', description: '', cost: 160, unitCost: 40, multiplier: 4, catalogUnitCost: 50, catalogCost: 200 } as any;
const plain = { serviceId: 's1', name: 'PCR', description: '', cost: 200, unitCost: 50, multiplier: 4 } as any;

describe.each([
  ['SOW.services', new SowServiceLineFieldsResolver()],
  ['version and live lines', new SowVersionServiceLineFieldsResolver()]
])('%s: catalog figures (14)', (_where, resolver: any) => {
  it.each([['damplab-staff'], ['technician']])('shows them to %s, which holds internal-fields:read', (role) => {
    expect(resolver.catalogUnitCost(edited, as(role))).toBe(50);
    expect(resolver.catalogCost(edited, as(role))).toBe(200);
  });

  it.each([['external-customer'], ['internal-customer'], ['client-unassisted-equipment-user']])('returns null to %s', (role) => {
    expect(resolver.catalogUnitCost(edited, as(role))).toBeNull();
    expect(resolver.catalogCost(edited, as(role))).toBeNull();
  });

  it('returns null for a line nobody edited', () => {
    expect(resolver.catalogUnitCost(plain, as('damplab-staff'))).toBeNull();
  });
});

describe('SowVersionInputs.lineOverrides', () => {
  it('reads a version frozen before overrides existed as an empty list', () => {
    expect(new SowVersionInputsFieldsResolver().lineOverrides({} as any)).toEqual([]);
  });

  it('returns the stored list', () => {
    expect(new SowVersionInputsFieldsResolver().lineOverrides({ lineOverrides: [{ nodeId: 'n', unitCost: 1 }] } as any)).toEqual([{ nodeId: 'n', unitCost: 1 }]);
  });
});
