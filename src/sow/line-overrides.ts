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

/** An overridden line always carries `catalogCost`; `catalogUnitCost` is absent when the line stored no unit price. */
export function isOverriddenLine(line: Partial<OverridableLine> | null | undefined): boolean {
  return line?.catalogCost != null;
}

/**
 * Prices each line that has an override at the override's unit price, keeping the catalog figures it
 * replaced. Works from those catalog figures, so re-applying is idempotent, and restores them
 * exactly when the override is gone: a line stored with no `unitCost` comes back with none.
 * Equipment-use lines and lines without a node id are never priced.
 */
export function applyLineOverrides<T extends OverridableLine>(lines: readonly T[] | null | undefined, overrides: readonly LineOverride[] | null | undefined): T[] {
  const byNode = new Map<string, number>();
  for (const o of overrides ?? []) byNode.set(o.nodeId, o.unitCost);

  return (lines ?? []).map((line): T => {
    const overridden = isOverriddenLine(line);
    // On an overridden line the current unitCost is the override, so the base is the catalog pair.
    const baseUnit = overridden ? line.catalogUnitCost : line.unitCost;
    const baseTotal = overridden ? line.catalogCost : line.cost;
    const price = line.nodeId != null ? byNode.get(line.nodeId) : undefined;

    if (price !== undefined && !isEquipmentLineDescription(line.description)) {
      // Strip the catalog keys by destructuring: an explicit `undefined` in a Mixed sub-document can be stored as null.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { catalogUnitCost, catalogCost, ...rest } = line;
      const m = Number(line.multiplier);
      const multiplier = Number.isFinite(m) && m > 0 ? m : 1;
      const priced = { ...rest, ...(baseUnit != null ? { catalogUnitCost: baseUnit } : {}), catalogCost: baseTotal, unitCost: price, cost: round2(price * multiplier) } as unknown as T;
      // Re-applying the same price changes nothing: hand back the line itself, so callers can tell.
      return overridden && sameFields(priced, line) ? line : priced;
    }
    if (overridden) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { catalogUnitCost, catalogCost, unitCost, ...rest } = line;
      return { ...rest, ...(baseUnit != null ? { unitCost: baseUnit } : {}), cost: baseTotal } as unknown as T;
    }
    return line;
  });
}

function sameFields(a: object, b: object): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/** Whether two override lists name the same prices, in any order. An absent list and [] are equal. */
export function sameLineOverrides(a: readonly LineOverride[] | null | undefined, b: readonly LineOverride[] | null | undefined): boolean {
  const x = [...(a ?? [])].sort(byNodeId);
  const y = [...(b ?? [])].sort(byNodeId);
  return x.length === y.length && x.every((o, i) => o.nodeId === y[i].nodeId && o.unitCost === y[i].unitCost);
}

export function byNodeId(x: { nodeId: string }, y: { nodeId: string }): number {
  return x.nodeId < y.nodeId ? -1 : x.nodeId > y.nodeId ? 1 : 0;
}

export function normalizeLineOverrides(input: ReadonlyArray<{ nodeId: string; unitCost: number }>): LineOverride[] {
  const seen = new Set<string>();
  // Sorted by node id, so every stored list has one order and a reordered list reads as equal.
  const list = input.map(({ nodeId, unitCost }) => {
    // Check the raw price and the value stored. A raw negative is refused even when it rounds to -0,
    // and round2 multiplies by 100 first, so a huge finite price rounds to Infinity. `+ 0` stores a -0 as 0.
    const cents = typeof unitCost === 'number' && unitCost >= 0 ? round2(unitCost) + 0 : NaN;
    if (!Number.isFinite(cents)) {
      throw new BadRequestException('Each line price must be a number of zero or more.');
    }
    const id = String(nodeId);
    if (seen.has(id)) throw new BadRequestException('A line can have only one edited price.');
    seen.add(id);
    return { nodeId: id, unitCost: cents };
  });
  return list.sort(byNodeId);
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

export interface JobStep {
  serviceId: string;
  nodeId: string;
}

/**
 * A1. A document line with no node id takes the id of the job's step for the
 * same service, but only when that service is on exactly one document line and
 * exactly one job step. The count covers every line on each side, including
 * lines that already carry an id and equipment-use lines, and a line is not
 * linked when its candidate id already sits on another document line. An
 * equipment-use line is never linked. Nothing else on a linked line changes:
 * an old SOW's figures are pinned by
 * test/integration/legacy-sow-pricing-pin.spec.ts. The UI twin is
 * damplab-ui/src/components/sow/sowTypes.ts. A line it does not link is
 * returned by reference.
 */
export function linkLineNodeIds<T extends { serviceId?: unknown; _id?: unknown; nodeId?: string | null; description?: string | null }>(
  lines: readonly T[] | null | undefined,
  steps: ReadonlyArray<{ serviceId?: unknown; nodeId?: string | null }> | null | undefined
): T[] {
  const doc = lines ?? [];
  const live = steps ?? [];
  const key = (l: { serviceId?: unknown; _id?: unknown }): string => String(l.serviceId ?? l._id ?? '');
  const count = (items: ReadonlyArray<{ serviceId?: unknown; _id?: unknown }>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
    return counts;
  };
  const docCounts = count(doc);
  const stepCounts = count(live);
  const taken = new Set(doc.map((l) => l.nodeId).filter((n): n is string => n != null));

  return doc.map((line) => {
    const k = key(line);
    if (line.nodeId || isEquipmentLineDescription(line.description) || !k) return line;
    if (docCounts.get(k) !== 1 || stepCounts.get(k) !== 1) return line;
    const step = live.find((s) => key(s) === k);
    if (!step?.nodeId || taken.has(String(step.nodeId))) return line;
    return { ...line, nodeId: String(step.nodeId) };
  });
}
