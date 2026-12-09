/** Form values may represent an empty nullable field as either null or "". */
export function crmDraftValuesEqual(left: unknown, right: unknown): boolean {
  if ((left == null || left === "") && (right == null || right === "")) return true;
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value, index) => crmDraftValuesEqual(value, right[index]));
  if (left && right && typeof left === "object" && typeof right === "object") {
    const first = left as Record<string, unknown>, second = right as Record<string, unknown>;
    return [...new Set([...Object.keys(first), ...Object.keys(second)])].every(key => crmDraftValuesEqual(first[key], second[key]));
  }
  return false;
}

/** Three-way refresh: keep unsaved edits; acknowledge only the submitted values. */
export function mergeCrmDraft<T extends object>(draft: T, before: T, confirmed: T, submitted?: Partial<T>): T {
  const result = { ...confirmed };
  for (const key of Object.keys(draft) as Array<keyof T>) {
    const wasSubmitted = submitted && Object.hasOwn(submitted, key);
    const comparison = wasSubmitted ? submitted[key] : before[key];
    if (!crmDraftValuesEqual(draft[key], comparison)) result[key] = draft[key];
  }
  return result;
}
