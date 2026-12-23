# How other games handle AI content and licensing

A survey of how mod platforms and game stores handle AI-generated content,
disclosure, and copyright or licence enforcement. It complements `PRIOR_ART.md`,
which covers mod formats. It feeds the mod policy for Krabbieland.

**Source quality.** These come from web searches, news coverage and community
threads. I did not read the official policy pages in full. Several results
disagree on dates and wording. Check each platform's current policy page before
relying on a claim here. Anything I could not confirm from a primary source is
marked as such.

## Summary table

| Platform | AI-generated content | Disclosure | Copyright / licence enforcement |
| --- | --- | --- | --- |
| Factorio mod portal | No official policy found. Community asks for a tag. | Voluntary, not enforced | Not found |
| Minecraft Marketplace | No AI disclosure rule found. Mojang says it does not use generative AI itself. | None found | Creator terms limit brand promotion and sales channels |
| Steam (store, Workshop) | Allowed; disclosure required for consumer-facing AI content | Store-page disclosure form (2026 revision) | Valve removes content on DMCA notice; abuse reported |
| Nexus Mods | Allowed. No ban. | Mandatory for new uploads from 2026 | Removal on a credible rights-holder complaint |
| Modrinth | Fully or nearly fully AI-generated projects not allowed. AI-assisted allowed with disclosure. | "Contains AI-generated content" flag | Content rules (fork and divergence rules) |
| Bethesda Creations | Generative AI content banned (2023 FAQ) | Not applicable (ban) | Bethesda approves paid content; rights checks |

## Factorio

- **AI policy.** No official mod portal rule was found. The forum has a long
  community thread on an "AI generated assets and disclosure" tag. A user in the
  thread says Wube does not police existing tags, and a proposed tickbox for
  AI use was not confirmed as adopted
  ([Factorio forum: AI generated assets and disclosure](https://forums.factorio.com/131622),
  [Mandatory AI tag thread](https://forums.factorio.com/viewtopic.php?p=698123)).
- **Enforcement.** Community consensus is that disclosure relies on asking nicely.
- **Licensing.** Not covered in the results I found.

**Take:** the community has already asked for a disclosure tag. Our rules should
define disclosure before a community asks for it.

**Avoid:** a voluntary tag that nobody enforces.

## Minecraft (Mojang and Marketplace)

- **AI policy.** No Marketplace rule on AI content was found. Mojang has said it
  has no plans to use generative AI in its own development
  ([TechRadar](https://www.techradar.com/uk/gaming/gaming-industry/minecraft-developer-rejects-generative-ai-its-important-that-it-makes-us-feel-happy-to-create-as-humans)).
- **Creator terms.** The 2023 EULA update limits creators from using mods or
  worlds to promote brands, and limits sales to approved channels. These are the
  results I could confirm from a secondary compliance summary
  ([Minecraft Usage Guidelines summary](https://conductatlas.com/platform/minecraft/minecraft-usage-guidelines/commercial-monetization-permission-limited/),
  [Minecraft terms](https://www.minecraft.net/en-us/terms)).

**Take:** a clear rule on what creators may and may not do with the platform's
name and channels.

## Steam (Valve)

- **AI policy.** Valve's January 2026 revision narrowed the AI disclosure form to
  content players see or interact with. Background efficiency tools are exempt
  ([PC Gamer](https://www.pcgamer.com/software/ai/steam-updates-ai-disclosure-form-to-specify-that-its-focused-on-ai-generated-content-that-is-consumed-by-players-not-efficiency-tools-used-behind-the-scenes/),
  [VGC](https://www.videogameschronicle.com/news/valve-has-significantly-rewritten-steams-rules-for-how-developers-much-disclose-ai-use)).
- **Sources conflict on enforcement.** Most say disclosure is mandatory. One says
  it is voluntary and not enforced by moderation. I could not resolve this.
- **Copyright.** Valve treats a valid DMCA notice as a required takedown, to keep
  its safe-harbour protection. The author is notified and asked to show their
  work does not infringe. Reports from 2025 describe a wave of false or abusive
  notices removing mods, and the process gives claimants a lot of power
  ([Notebookcheck](https://www.notebookcheck.net/DMCA-abuse-on-Steam-is-out-of-control-and-Valve-isn-t-fixing-it.1084373.0.html),
  [Vice](https://www.vice.com/en/article/steam-has-a-serious-dmca-problem-and-players-are-begging-valve-to-fix-it/)).
  I found no official Valve page on counter-notices.

**Take:** remove on a valid notice, and tell the author.

**Avoid:** a process where anyone can remove work without evidence. We need a
counter-notice path that keeps the content up while a claim is checked.

## Nexus Mods

- **AI policy.** AI content is not banned. From November 2026, new uploads must
  declare AI use. The labels are: AI-Generated Content, AI Media (promotional art
  and text) and AI-Assisted (human-led, with AI in a supporting role). AI-Assisted
  needs a public note on which tools were used and where the output appears.
  Existing uploads have a 60-day grace period ([PC Gamer](https://pcgamer.com/games/nexus-mods-takes-the-valve-approach-to-ai-generated-content-no-outright-bans-but-mandatory-disclosures),
  [GamesRadar](https://www.gamesradar.com/games/nexus-mods-introduces-mandatory-ai-disclosures-and-lets-users-filter-out-machine-generated-mods-we-are-pro-human-creativity/)).
- **Player controls.** Players can filter AI content on game and home pages.
- **Training.** Nexus says it will not use mods to train AI, and will not license
  them to anyone who does. Authors can set whether non-Nexus parties may use
  their work for AI, with the default "Ask Me" ([Nexus news](https://nexusmods.com/news/14850)).
- **Copyright.** Content may be removed on a credible complaint from an affected
  creator or rights holder. I found no DMCA procedure in the results.
- **Enforcement.** Mostly manual moderation and community reports. Expect missed
  and mis-tagged uploads.

**Take:** a three-way disclosure label, a grace period for existing content, a
player filter, and a per-work setting for AI training use.

## Modrinth

- **AI policy.** Since August 2026, Content Rules have a section on generative
  AI. Fully or nearly fully AI-generated projects are not allowed. AI-assisted
  projects are allowed where the human contributed in a primary and significant
  way, and must disclose it. The Content Rules page I could reach did not show
  the section, so the exact wording is unconfirmed ([Modrinth AI policy](https://modrinth.com/news/article/ai-policy-and-disclosures/),
  [Modrinth support](https://support.modrinth.com/en/articles/16551575)).
- **Disclosure.** A "Contains AI-generated content" flag is required when
  substantial code or assets are AI-generated. Textures, models and logos
  count as assets.
- **Enforcement.** Purely prompt-generated projects can be unlisted, but not
  shown in public search.
- **Forks.** Forks must meet the content rules on divergence, whatever the AI role.

**Take:** a precise test for "AI-generated" versus "AI-assisted", a flag that
covers code and assets, and a rule that treats AI-made forks the same as originals.

## Bethesda Creations

- **AI policy.** Generative AI content is banned from Creations, according to the
  December 2023 FAQ. I found no post-2023 change, so check the current FAQ
  ([GameBusiness.jp](https://www.gamebusiness.jp/article/2023/12/07/22533.html),
  [GamesRadar](https://www.gamesradar.com/skyrims-controversial-new-paid-modding-platform-gets-one-thing-right-banning-ai-mods)).
- **Rights.** Creations must be all-new. Reusing older releases or other authors'
  work needs a contract. Paid items are approved by Bethesda, and creators must
  be vetted to become verified.

**Take:** when money is involved, the platform checks rights before release.

## Patterns across platforms

1. **Disclosure is becoming standard.** Steam, Nexus and Modrinth all ask for it.
   The labels differ, but the three-way split (generated, media, assisted) from
   Nexus is the clearest.
2. **Bans are rare outside paid stores.** Modrinth bans mostly-AI projects. Nexus
   and Steam allow AI with disclosure. Bethesda bans it for paid content.
3. **Copyright is handled by notice and takedown.** No platform surveyed runs a
   proactive rights check on mods. Notice-and-takedown with a counter-notice
   path is the common baseline. The 2025 Steam problems show what happens without
   one.
4. **Enforcement is mostly manual and community-driven.** Expect the rule to be
   as strong as the reports behind it.

## What this means for Krabbieland

For a mod platform that a school may use, we should go further than the
open platforms, and set rules before the community asks:

1. **Disclosure at upload.** Each mod declares AI use with the three labels
   (generated, media, assisted). The label is part of the manifest and is shown
   to players.
2. **Assets carry provenance.** Each third-party asset, and each AI-made asset,
   has a licence, source and author recorded in the mod's credits. This ties in
   with rule 9 of `MOD_RULES.md`.
3. **Bans where the stakes are high.** Content that is mostly generated by AI and
   contains copyrighted material is refused. Mods for the school platform should
   be checked by a person before they are listed.
4. **A notice path with a counter-notice.** A rights holder can report content.
   The content is hidden while the claim is checked, the author is told, and the
   author can reply. Removal without evidence is not allowed.
5. **Player-facing filter.** Players can hide AI-labelled mods, as Nexus allows.
6. **Training use is opt-in.** Authors choose whether their mod may be used for AI
   training. The default is no.

These are proposals. Whether Krabbieland bans, labels, or allows AI-made content
is a policy decision for the project owner and the team, not something this survey settles.
