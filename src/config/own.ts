/**
 * The record's own value under a key a user chose. A plain object also answers `constructor`, `toString` and their
 * like from its prototype, and none of those is an entry unless someone wrote it.
 */
export const ownValue = <Value>(
  record: Readonly<Record<string, Value>> | undefined,
  key: string,
): Value | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
