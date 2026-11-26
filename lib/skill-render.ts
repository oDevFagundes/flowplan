// The text a skill hands an AI client (lib/skills.ts), safe for the
// browser: the settings page's test shows exactly what the server sends.
// {{name}} becomes the argument's value, $ARGUMENTS all given values in the
// order of the arguments; unknown placeholders stay as written.
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_ARGUMENT = /^[a-z][a-z0-9_]{0,31}$/;
export const SKILL_BODY_MAX = 100_000;
export const SKILL_DESCRIPTION_MAX = 1024;
export const SKILL_ARGUMENTS_MAX = 10;
export type SkillArgument = { name: string; description: string; required: boolean };

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
// The required arguments without a value.
export const missingArguments = (args: readonly SkillArgument[], values: Record<string, unknown>) => args.filter((a) => a.required && !text(values[a.name]).trim()).map((a) => a.name);
export function fillSkill(body: string, args: readonly SkillArgument[], values: Record<string, unknown> = {}): string {
  const known = new Set(args.map((a) => a.name));
  const joined = args
    .map((a) => text(values[a.name]).trim())
    .filter(Boolean)
    .join(" ");
  return body.replace(/\{\{\s*([a-z][a-z0-9_]{0,31})\s*\}\}/g, (match, name: string) => (known.has(name) ? text(values[name]) : match)).replaceAll("$ARGUMENTS", joined);
}
// The slash command Claude Code shows for a prompt of the "flowplan" server.
export const slashCommand = (name: string, server = "flowplan") => `/mcp__${server}__${name}`;
