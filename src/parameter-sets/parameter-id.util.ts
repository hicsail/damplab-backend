/**
 * Parameter ids from names. Mirrors damplab-ui/src/utils/idFromName.ts
 * (`idFromName`, `setParameterBaseId`); keep the two in step.
 */
export function idFromName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

/** Rule 1 (parameter-id-uniqueness): a set parameter's id starts from "<set name>_<parameter name>". */
export function setParameterBaseId(setName: string, parameterName: string): string {
  return idFromName(`${String(setName ?? '').trim()}_${String(parameterName ?? '').trim()}`);
}

/** `base`, or the first of base_2, base_3… that is not taken. */
export function firstFreeId(base: string, taken: ReadonlySet<string>): string {
  let next = base;
  let i = 2;
  while (taken.has(next)) {
    next = `${base}_${i}`;
    i += 1;
  }
  return next;
}
