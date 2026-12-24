import type { ModQuestFile } from '#types/system/mods/mods'

/** The JSON text for a quest file: two-space indent, trailing newline. */
export function renderQuestJson(file: ModQuestFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}
