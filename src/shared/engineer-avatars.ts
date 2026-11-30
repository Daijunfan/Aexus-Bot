const ARCHIVED_ENGINEER_AVATARS = {
  'aexus-slate': { name: 'Slate', color: '#516f8b', family: 'engineer' },
  'aexus-pine': { name: 'Pine', color: '#4d665b', family: 'engineer' },
  'aexus-alloy': { name: 'Alloy', color: '#5b636b', family: 'engineer' },
  'aexus-ember': { name: 'Ember', color: '#816154', family: 'engineer' },
  'aexus-vector': { name: 'Vector', color: '#59728b', family: 'research' },
  'aexus-alder': { name: 'Alder', color: '#566575', family: 'research' },
  'aexus-rhone': { name: 'Rhône', color: '#696057', family: 'research' },
} as const

const ACTIVE_ENGINEER_AVATARS = {
  'aexus-rowan': { name: 'Rowan', color: '#526e86', family: 'engineer' },
  'aexus-maya': { name: 'Maya', color: '#536b90', family: 'engineer' },
  'aexus-ellis': { name: 'Ellis', color: '#526f69', family: 'research' },
  'aexus-leo': { name: 'Leo', color: '#336d72', family: 'engineer' },
  'aexus-theo': { name: 'Theo', color: '#646486', family: 'research' },
  'aexus-clara': { name: 'Clara', color: '#4a7466', family: 'research' },
  'aexus-owen': { name: 'Owen', color: '#667355', family: 'engineer' },
  'aexus-caleb': { name: 'Caleb', color: '#686970', family: 'engineer' },
  'aexus-miles': { name: 'Miles', color: '#536e96', family: 'research' },
  'aexus-iris': { name: 'Iris', color: '#656689', family: 'research' },
  'aexus-julian': { name: 'Julian', color: '#45645f', family: 'research' },
  'aexus-felix': { name: 'Felix', color: '#3b6d83', family: 'engineer' },
  'aexus-nolan': { name: 'Nolan', color: '#696782', family: 'engineer' },
  'aexus-nora': { name: 'Nora', color: '#486a73', family: 'engineer' },
  'aexus-adrian': { name: 'Adrian', color: '#785f73', family: 'research' },
  'aexus-simon': { name: 'Simon', color: '#4f7276', family: 'research' },
  'aexus-dorian': { name: 'Dorian', color: '#60546f', family: 'engineer' },
  'aexus-elena': { name: 'Elena', color: '#765e72', family: 'research' },
  'aexus-hugo': { name: 'Hugo', color: '#4d6f66', family: 'engineer' },
  'aexus-lucas': { name: 'Lucas', color: '#525e79', family: 'research' },
} as const

export const ENGINEER_AVATARS = { ...ACTIVE_ENGINEER_AVATARS, ...ARCHIVED_ENGINEER_AVATARS } as const
export type EngineerAvatar = keyof typeof ENGINEER_AVATARS
type ActiveEngineerAvatar = keyof typeof ACTIVE_ENGINEER_AVATARS
export const ENGINEER_AVATAR_IDS = Object.keys(ACTIVE_ENGINEER_AVATARS) as ActiveEngineerAvatar[]
export const ARCHIVED_ENGINEER_AVATAR_IDS = Object.keys(ARCHIVED_ENGINEER_AVATARS) as (keyof typeof ARCHIVED_ENGINEER_AVATARS)[]

export function isEngineerAvatar(id?: string): id is ActiveEngineerAvatar {
  return Boolean(id && Object.hasOwn(ACTIVE_ENGINEER_AVATARS, id))
}
