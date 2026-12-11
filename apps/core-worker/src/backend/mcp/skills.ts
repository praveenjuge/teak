import { Effect, Layer } from "effect";
import { McpServer, Skill } from "effect/ai";
import teakSkillMarkdown from "../../../../../plugins/teak/skills/teak/SKILL.md";

/**
 * The Teak skill MCP clients find on the server (MCP Skills extension), the
 * same SKILL.md the Claude plugin ships from plugins/teak. It is written for
 * an agent that has Teak's MCP tools.
 */
export const TEAK_SKILL_URI = "skill://teak/SKILL.md";

/** The plugin's skill, validated: frontmatter, name and paths. */
export const teakSkill: Effect.Effect<Skill.Skill> = Skill.fromFiles({
  "SKILL.md": teakSkillMarkdown,
}).pipe(Effect.orDie);

/**
 * Registers the Teak skill on a request's server. The file is served as the
 * plugin has it, byte for byte, once `teakSkill` has checked it.
 */
export const skillRegistrations: Layer.Layer<
  never,
  never,
  McpServer.McpServer
> = Layer.effectDiscard(
  teakSkill.pipe(
    Effect.andThen(
      McpServer.registerSkill({
        uri: TEAK_SKILL_URI,
        files: { "SKILL.md": teakSkillMarkdown },
      })
    ),
    Effect.orDie
  )
);
