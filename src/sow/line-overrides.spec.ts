import { BadRequestException } from '@nestjs/common';
import { applyLineOverrides, assertNoEquipmentOverrides, isOverriddenLine, linkLineNodeIds, normalizeLineOverrides, overridesOnLines } from './line-overrides';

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
  it('is true for a line carrying a catalog total, with or without a catalog unit price', () => {
    expect(isOverriddenLine({ catalogCost: 0 })).toBe(true);
    expect(isOverriddenLine({ catalogCost: 20 })).toBe(true);
    expect(isOverriddenLine({ catalogCost: 20, catalogUnitCost: 5 })).toBe(true);
    expect(isOverriddenLine({ catalogCost: null })).toBe(false);
    expect(isOverriddenLine({ catalogUnitCost: 5 })).toBe(false);
    expect(isOverriddenLine(pcr)).toBe(false);
  });
});

describe('applyLineOverrides on a line stored with no unitCost (F9)', () => {
  const noUnit = { serviceId: 'svc-d', nodeId: 'node-4', name: 'Quote', description: '', cost: 75, multiplier: 1 };
  const price = [{ nodeId: 'node-4', unitCost: 60 }];

  it('override then reset returns the line exactly, with no unitCost', () => {
    const [applied] = applyLineOverrides([noUnit], price);
    expect(applied).toMatchObject({ unitCost: 60, cost: 60, catalogCost: 75 });
    expect('catalogUnitCost' in applied).toBe(false);
    const [restored] = applyLineOverrides([applied], []);
    expect(restored).toStrictEqual(noUnit);
    expect('unitCost' in restored).toBe(false);
  });

  it('override then reset returns a line that had a unitCost exactly', () => {
    const [applied] = applyLineOverrides([pcr], [{ nodeId: 'node-1', unitCost: 40 }]);
    expect(applyLineOverrides([applied], [])[0]).toStrictEqual(pcr);
  });

  it('re-applying an override to the overridden line is idempotent, and re-pricing keeps the base', () => {
    const once = applyLineOverrides([noUnit], price);
    expect(applyLineOverrides(once, price)).toStrictEqual(once);
    const repriced = applyLineOverrides(once, [{ nodeId: 'node-4', unitCost: 10 }]);
    expect(repriced[0]).toMatchObject({ unitCost: 10, cost: 10, catalogCost: 75 });
    expect('catalogUnitCost' in repriced[0]).toBe(false);
    expect(applyLineOverrides(repriced, [])[0]).toStrictEqual(noUnit);
  });
});

describe('normalizeLineOverrides (15)', () => {
  it('returns the list sorted by node id', () => {
    expect(
      normalizeLineOverrides([
        { nodeId: 'node-b', unitCost: 1 },
        { nodeId: 'node-a', unitCost: 2 }
      ])
    ).toEqual([
      { nodeId: 'node-a', unitCost: 2 },
      { nodeId: 'node-b', unitCost: 1 }
    ]);
  });

  it('rounds each price to the cent', () => {
    expect(normalizeLineOverrides([{ nodeId: 'node-1', unitCost: 39.999 }])).toEqual([{ nodeId: 'node-1', unitCost: 40 }]);
  });

  it('accepts zero (16)', () => {
    expect(normalizeLineOverrides([{ nodeId: 'node-1', unitCost: 0 }])).toEqual([{ nodeId: 'node-1', unitCost: 0 }]);
  });

  it('accepts a literal -0 and stores it as +0', () => {
    const [{ unitCost }] = normalizeLineOverrides([{ nodeId: 'node-1', unitCost: -0 }]);
    expect(Object.is(unitCost, 0)).toBe(true);
  });

  it.each([[-0.01], [-0.004], [-0.005], [NaN], [Infinity], [1e307]])('refuses a unit price of %p', (unitCost) => {
    const save = (): unknown => normalizeLineOverrides([{ nodeId: 'node-1', unitCost }]);
    expect(save).toThrow(BadRequestException);
    expect(save).toThrow('Each line price must be a number of zero or more.');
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

describe('linkLineNodeIds (A1)', () => {
  const steps = [
    { serviceId: 'svc-a', nodeId: 'node-1' },
    { serviceId: 'svc-b', nodeId: 'node-2' },
    { serviceId: 'svc-b', nodeId: 'node-3' },
    { serviceId: 'svc-eq', nodeId: 'node-eq' }
  ];
  const oldPcr = { serviceId: 'svc-a', name: 'PCR', description: '', cost: 200, unitCost: 50, multiplier: 4, pricingDetails: pcr.pricingDetails };
  const oldSeq1 = { serviceId: 'svc-b', name: 'Seq 1', description: '', cost: 100, unitCost: 50, multiplier: 2 };
  const oldSeq2 = { serviceId: 'svc-b', name: 'Seq 2', description: '', cost: 250, unitCost: 50, multiplier: 5 };
  const oldConfocal = { serviceId: 'svc-eq', name: 'Confocal', description: confocal.description, cost: 600, unitCost: 30, multiplier: 20 };

  it('gives a line the step id when its service is on one line of each side, and changes nothing else', () => {
    expect(linkLineNodeIds([oldPcr], steps)).toEqual([{ ...oldPcr, nodeId: 'node-1' }]);
  });

  it('links nothing for a service on two document lines or on two job steps', () => {
    const out = linkLineNodeIds([oldPcr, oldSeq1, oldSeq2], steps);
    expect((out[0] as { nodeId?: string }).nodeId).toBe('node-1');
    expect(out[1]).toBe(oldSeq1);
    expect(out[2]).toBe(oldSeq2);
    expect(linkLineNodeIds([oldSeq1], steps)[0]).toBe(oldSeq1);
  });

  it('counts lines that already carry an id, and never gives two lines one id', () => {
    expect(linkLineNodeIds([{ ...oldPcr, nodeId: 'node-9' }, oldPcr], steps)[1]).toBe(oldPcr);
    const stale = { serviceId: 'svc-z', name: 'Z', description: '', cost: 1, nodeId: 'node-1' };
    expect(linkLineNodeIds([stale, oldPcr], steps)[1]).toBe(oldPcr);
  });

  it('never links an equipment-use line, or a line whose service left the job', () => {
    expect(linkLineNodeIds([oldConfocal], steps)[0]).toBe(oldConfocal);
    expect(linkLineNodeIds([oldPcr], [{ serviceId: 'svc-b', nodeId: 'node-2' }])[0]).toBe(oldPcr);
  });

  it('leaves a linked line as it is, and reads missing input as nothing to link', () => {
    expect(linkLineNodeIds([pcr], steps)[0]).toBe(pcr);
    expect(linkLineNodeIds(undefined, steps)).toEqual([]);
    expect(linkLineNodeIds([oldPcr], undefined)[0]).toBe(oldPcr);
  });

  it('hands applyLineOverrides a line it can price, from the figures the line already had (5)', () => {
    const [priced] = applyLineOverrides(linkLineNodeIds([oldPcr], steps), [{ nodeId: 'node-1', unitCost: 40 }]);
    expect(priced).toMatchObject({ nodeId: 'node-1', unitCost: 40, cost: 160, catalogUnitCost: 50, catalogCost: 200 });
  });
});
