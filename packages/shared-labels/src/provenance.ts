// Where a derived value printed on a report comes from (roadmap C3):
// - `computed`: the software's proposal, recomputed from its inputs each time
//   a draft is saved;
// - `entered`: the doctor replaced (or cleared) it — never recomputed.
// `imported` (scanner SR) is reserved for the SR import and not accepted yet.
export const VALUE_SOURCES = ["computed", "entered"] as const;

export type ValueSource = (typeof VALUE_SOURCES)[number];

export function isValueSource(value: unknown): value is ValueSource {
  return (VALUE_SOURCES as readonly unknown[]).includes(value);
}

/** Longest label the doctor may type in place of a derived one (band, Flux). */
export const DERIVED_LABEL_MAX_LENGTH = 80;
