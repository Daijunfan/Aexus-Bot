export const ENGINEER_AVATARS = {
  'aexus-slate': { name: 'Slate', color: '#516f8b', family: 'engineer' },
  'aexus-pine': { name: 'Pine', color: '#4d665b', family: 'engineer' },
  'aexus-alloy': { name: 'Alloy', color: '#5b636b', family: 'engineer' },
  'aexus-ember': { name: 'Ember', color: '#816154', family: 'engineer' },
  'aexus-vector': { name: 'Vector', color: '#59728b', family: 'research' },
  'aexus-alder': { name: 'Alder', color: '#566575', family: 'research' },
  'aexus-rhone': { name: 'Rhône', color: '#696057', family: 'research' },
} as const

export type EngineerAvatar = keyof typeof ENGINEER_AVATARS
export const ENGINEER_AVATAR_IDS = Object.keys(ENGINEER_AVATARS) as EngineerAvatar[]
export const GROK_BOT_AVATAR = 'grok-bot' as const

export function isEngineerAvatar(id?: string): id is EngineerAvatar {
  return Boolean(id && Object.hasOwn(ENGINEER_AVATARS, id))
}
