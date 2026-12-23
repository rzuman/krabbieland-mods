/**
 * King Donald Crab quests. The compiler checks this file against `ModQuestFile`.
 * `bun run mods:quests` writes `quests.json` from it, and the server loads that JSON.
 */
import { CharacterIdEnum } from '#types/ids'
import { GameObjectType } from '#types/world/game-objects'
import {
  QuestCategory,
  QuestConfigId,
  QuestObjectiveType,
} from '#types/community/quests'
import type { ModQuestFile } from '#types/system/mods/mods'

const quests: ModQuestFile = {
  quests: [
    {
      id: 'premium-sand-empire',
      category: QuestCategory.MAIN,
      title: 'game:mod.king-donald-crab/quests.premiumSandEmpire.title',
      description:
        'game:mod.king-donald-crab/quests.premiumSandEmpire.description',
      assigned: CharacterIdEnum.MARKETEER,
      objectives: [
        {
          type: QuestObjectiveType.INTERACT_WITH_OBJECT,
          description:
            'game:mod.king-donald-crab/quests.premiumSandEmpire.objectives.step1',
          target: 1,
          dialog:
            'game:mod.king-donald-crab/quests.premiumSandEmpire.dialog.step1',
          targetObjectType: GameObjectType.STORE,
        },
        {
          type: QuestObjectiveType.INTERACT_WITH_OBJECT,
          description:
            'game:mod.king-donald-crab/quests.premiumSandEmpire.objectives.step2',
          target: 1,
          dialog: [
            'game:mod.king-donald-crab/quests.premiumSandEmpire.dialog.step2page1',
            'game:mod.king-donald-crab/quests.premiumSandEmpire.dialog.step2page2',
            'game:mod.king-donald-crab/quests.premiumSandEmpire.dialog.step2page3',
          ],
          targetObjectType: 'sandcastle',
        },
        {
          type: QuestObjectiveType.INTERACT_WITH_OBJECT,
          description:
            'game:mod.king-donald-crab/quests.premiumSandEmpire.objectives.step3',
          target: 1,
          dialog:
            'game:mod.king-donald-crab/quests.premiumSandEmpire.dialog.step3',
          targetObjectType: GameObjectType.STORE,
        },
      ],
      reward: {
        kelp: 180,
        happinessBoost: 7,
        unlock: { quests: [QuestConfigId.BRAND_EXPANSION] },
      },
      weight: 5,
      requiresSequentialCompletion: true,
    },
  ],
}

export default quests
