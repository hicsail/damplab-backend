import { BadRequestException } from '@nestjs/common';
import { applyLineOverrides, assertNoEquipmentOverrides, isOverriddenLine, normalizeLineOverrides, overridesOnLines } from './line-overrides';

const pcr = {
  serviceId: 'svc-a',
  nodeId: 'node-1',
  name: 'PCR',
  description: '',
  cost: 200,
  unitCost: 50,
  multiplier: 4,
  pricingDetails: [{ label: 'Reads', quantity: 4, unitPrice: 50, total: 200 }]
};
const gel = { serviceId: 'svc-b', nodeId: 'node-2', name: 'Gel', description: '', cost: 20, unitCost: 20, multiplier: 1 };
const confocal = { serviceId: 'svc-eq', nodeId: 'node-eq', name: 'Confocal', description: 'Confocal — 10 hrs/wk x 2 wks (estimate; billed on actual hours)', cost: 600, unitCost: 30, multiplier: 20 };
const legacy = { serviceId: 'svc-c', name: 'Legacy', description: '', cost: 75 };

describe('applyLineOverrides', () => {
  it('prices the matching line at U and round2(U x M), keeping the figures it replaced (5)', () => {
    const [line] = applyLineOverrides([pcr], [{ nodeId: 'node-1', unitCost: 40 }]);
    expect(line).toMatchObject({ unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200, pricingDetails: pcr.pricingDetails });
  });

  it('leaves a line with no override exactly as it was', () => {
    expect(applyLineOverrides([pcr, gel], [{ nodeId: 'node-1', unitCost: 40 }])[1]).toEqual(gel);
  });

  it('works from the catalog figures, so re-applying is idempotent', () => {
    const once = applyLineOverrides([pcr], [{ nodeId: 'node-1', unitCost: 40 }]);
    expect(applyLineOverrides(once, [{ nodeId: 'node-1', unitCost: 40 }])).toEqual(once);
    expect(applyLineOverrides(once, [{ nodeId: 'node-1', unitCost: 30 }])[0]).toMatchObject({ unitCost: 30, cost: 120, catalogUnitCost: 50, catalogCost: 200 });
  });

  it('restores the catalog figures to the cent and removes the catalog keys when the override goes (7)', () => {
    const [applied] = applyLineOverrides([pcr], [{ nodeId: 'node-1', unitCost: 40 }]);
    const [restored] = applyLineOverrides([applied], []);
    expect(restored).toEqual(pcr);
    expect('catalogUnitCost' in restored).toBe(false);
    expect('catalogCost' in restored).toBe(false);
  });

  it('accepts a unit price of zero, which bills $0.00 (16)', () => {
    expect(applyLineOverrides([pcr], [{ nodeId: 'node-1', unitCost: 0 }])[0]).toMatchObject({ unitCost: 0, cost: 0, catalogCost: 200 });
  });

  it('counts a missing, zero or negative multiplier as 1', () => {
    for (const multiplier of [undefined, null, 0, -2]) {
      expect(applyLineOverrides([{ ...gel, multiplier }], [{ nodeId: 'node-2', unitCost: 12.5 }])[0].cost).toBe(12.5);
    }
  });

  it('rounds the line total to the cent', () => {
    expect(applyLineOverrides([{ ...pcr, multiplier: 3 }], [{ nodeId: 'node-1', unitCost: 0.1 }])[0].cost).toBe(0.3);
  });

  it('never prices an equipment-use line or a line with no node id', () => {
    expect(applyLineOverrides([confocal, legacy], [{ nodeId: 'node-eq', unitCost: 1 }])).toEqual([confocal, legacy]);
  });

  it('ignores an override whose step is not on the lines (9)', () => {
    expect(applyLineOverrides([pcr], [{ nodeId: 'node-gone', unitCost: 1 }])).toEqual([pcr]);
  });

  it('treats a missing list as no overrides', () => {
    expect(applyLineOverrides([pcr], undefined)).toEqual([pcr]);
    expect(applyLineOverrides(undefined, [])).toEqual([]);
  });
});

describe('isOverriddenLine', () => {
  it('is true only for a line carrying a catalog unit price', () => {
    expect(isOverriddenLine({ catalogUnitCost: 0 })).toBe(true);
    expect(isOverriddenLine({ catalogUnitCost: null })).toBe(false);
    expect(isOverriddenLine(pcr)).toBe(false);
  });
});

describe('normalizeLineOverrides (15)', () => {
  it('rounds each price to the cent', () => {
    expect(normalizeLineOverrides([{ nodeId: 'node-1', unitCost: 39.999 }])).toEqual([{ nodeId: 'node-1', unitCost: 40 }]);
  });

  it('accepts zero (16)', () => {
    expect(normalizeLineOverrides([{ nodeId: 'node-1', unitCost: 0 }])).toEqual([{ nodeId: 'node-1', unitCost: 0 }]);
  });

  it.each([[-0.01], [NaN], [Infinity]])('refuses a unit price of %p', (unitCost) => {
    expect(() => normalizeLineOverrides([{ nodeId: 'node-1', unitCost }])).toThrow(BadRequestException);
  });

  it('refuses two prices for one step', () => {
    expect(() =>
      normalizeLineOverrides([
        { nodeId: 'node-1', unitCost: 1 },
        { nodeId: 'node-1', unitCost: 2 }
      ])
    ).toThrow(/only one edited price/);
  });
});

describe('assertNoEquipmentOverrides (15)', () => {
  it('refuses a price on an equipment-use line', () => {
    expect(() => assertNoEquipmentOverrides([{ nodeId: 'node-eq', unitCost: 1 }], [pcr, confocal])).toThrow(/billed from bookings/);
  });

  it('passes a price on a job-priced line, and one whose step is not on the lines', () => {
    expect(() =>
      assertNoEquipmentOverrides(
        [
          { nodeId: 'node-1', unitCost: 1 },
          { nodeId: 'node-gone', unitCost: 1 }
        ],
        [pcr, confocal]
      )
    ).not.toThrow();
  });
});

describe('overridesOnLines', () => {
  it('drops an override whose step is no longer on the lines (9)', () => {
    expect(
      overridesOnLines(
        [
          { nodeId: 'node-1', unitCost: 40 },
          { nodeId: 'node-gone', unitCost: 1 }
        ],
        [pcr, gel]
      )
    ).toEqual([{ nodeId: 'node-1', unitCost: 40 }]);
  });
});
