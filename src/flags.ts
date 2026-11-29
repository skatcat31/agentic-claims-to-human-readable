/**
 * The two vocabularies switches in this project speak.
 *
 * Query strings use the terse form (`?deidentify=1`, `?deidentify=true`);
 * environment variables also allow the conversational spellings
 * (`AI_ENABLE_THINKING=off`). Both lists live here so a reader never has to
 * guess which words a given switch accepts, and so adding a spelling is a
 * one-line change instead of an archaeology exercise.
 */

/** Values that mean "on": `1` or `true`, any case, optional surrounding space. */
export const TRUE_VALUES: readonly string[] = ['1', 'true'];

/** Values that mean explicitly "off": `0`, `false`, `no`, `off`. */
export const FALSE_VALUES: readonly string[] = ['0', 'false', 'no', 'off'];

function normalized(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** Is this switch on? */
export function isOn(value: string | null | undefined): boolean {
  return TRUE_VALUES.includes(normalized(value));
}

/** Is this switch explicitly switched off? */
export function isOff(value: string | null | undefined): boolean {
  return FALSE_VALUES.includes(normalized(value));
}
