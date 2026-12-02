import { BadRequestException } from '@nestjs/common';
import { isEquipmentLineDescription } from '../pricing/service-pricing.util';

export interface LineOverride {
  nodeId: string;
  unitCost: number;
}

export interface OverridableLine {
  nodeId?: string | null;
  description?: string | null;
  cost: number;
  unitCost?: number | null;
  multiplier?: number | null;
  catalogUnitCost?: number | null;
  catalogCost?: number | null;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isOverriddenLine(line: Partial<OverridableLine> | null | undefined): boolean {
  return line?.catalogUnitCost != null;
}

/**
 * Prices each line that has an override at the override's unit price, keeping the catalog figures it
 * replaced. Works from those catalog figures, so re-applying is idempotent, and restores them
 * exactly when the override is gone. Equipment-use lines and lines without a node id are never priced.
 */
export function applyLineOverrides<T extends OverridableLine>(lines: readonly T[] | null | undefined, overrides: readonly LineOverride[] | null | undefined): T[] {
  const byNode = new Map<string, number>();
  for (const o of overrides ?? []) byNode.set(o.nodeId, o.unitCost);

  return (lines ?? []).map((line): T => {
    const overridden = isOverriddenLine(line);
    const baseUnit = line.catalogUnitCost ?? line.unitCost ?? line.cost;
    const baseTotal = line.catalogCost ?? line.cost;
    const price = line.nodeId != null ? byNode.get(line.nodeId) : undefined;

    if (price !== undefined && !isEquipmentLineDescription(line.description)) {
      // Strip the catalog keys by destructuring: an explicit `undefined` in a Mixed sub-document can be stored as null.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { catalogUnitCost, catalogCost, ...rest } = line;
      const m = Number(line.multiplier);
      const multiplier = Number.isFinite(m) && m > 0 ? m : 1;
      return { ...rest, catalogUnitCost: baseUnit, catalogCost: baseTotal, unitCost: price, cost: round2(price * multiplier) } as unknown as T;
    }
    if (overridden) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { catalogUnitCost, catalogCost, ...rest } = line;
      return { ...rest, unitCost: baseUnit, cost: baseTotal } as unknown as T;
    }
    return line;
  });
}

export function normalizeLineOverrides(input: ReadonlyArray<{ nodeId: string; unitCost: number }>): LineOverride[] {
  const seen = new Set<string>();
  return input.map(({ nodeId, unitCost }) => {
    if (typeof unitCost !== 'number' || !Number.isFinite(unitCost) || unitCost < 0) {
      throw new BadRequestException('Each line price must be a number of zero or more.');
    }
    const id = String(nodeId);
    if (seen.has(id)) throw new BadRequestException('A line can have only one edited price.');
    seen.add(id);
    return { nodeId: id, unitCost: round2(unitCost) };
  });
}

export function assertNoEquipmentOverrides(overrides: readonly LineOverride[], lines: readonly OverridableLine[]): void {
  const equipmentNodes = new Set(lines.filter((l) => l.nodeId != null && isEquipmentLineDescription(l.description)).map((l) => l.nodeId as string));
  if (overrides.some((o) => equipmentNodes.has(o.nodeId))) {
    throw new BadRequestException('Equipment-use lines are billed from bookings, so their price cannot be edited here.');
  }
}

export function overridesOnLines(overrides: readonly LineOverride[], lines: readonly OverridableLine[]): LineOverride[] {
  const nodes = new Set(lines.map((l) => l.nodeId).filter((n): n is string => n != null));
  return overrides.filter((o) => nodes.has(o.nodeId));
}
