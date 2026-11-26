import type { ScheduledJob } from '../../../shared/scheduler'
import { describeNewsEventRule, isNewsEventRule, ruleHasBatchingOrFilters } from '../../../shared/news-events'
import { interfaceLocale, translate as uiText } from '../i18n'

export function scheduleLabel(job: Pick<ScheduledJob, 'rule'>) {
  if ('mission' in job && job.mission) return uiText('Mission · reminders until success')
  const rule = job.rule
  if (rule.kind === 'event') {
    if (isNewsEventRule(rule) && (rule.event === 'news.arrived' || ruleHasBatchingOrFilters(rule))) {
      const desc = describeNewsEventRule(rule, { isZh: interfaceLocale().startsWith('zh') })
      if (desc) return `${uiText('On real-time news')} · ${desc}`
    }
    return uiText(
      rule.event === 'signal'
        ? 'On API signal'
        : rule.event === 'news.arrived'
          ? 'On real-time news'
          : rule.event === 'channel.posted'
            ? 'On channel publication'
            : rule.event === 'message.received'
              ? 'On message received'
              : rule.event === 'session.completed'
                ? 'On session completed'
                : rule.event === 'monitor.output'
                  ? 'On monitor output'
                  : 'On monitor exit',
    )
  }
  if (rule.kind === 'once') return uiText('One time')
  if (rule.kind === 'interval') {
    const n = rule.everySeconds
    const [amount, unit] =
      n % 86400 === 0
        ? [n / 86400, 'day']
        : n % 3600 === 0
          ? [n / 3600, 'hour']
          : n % 60 === 0
            ? [n / 60, 'minute']
            : [n, 'second']
    return uiText('Every {0} {1}', [amount, uiText(unit + (amount === 1 ? '' : 's'))])
  }
  if (rule.kind === 'monthly')
    return uiText('Monthly · {0} · {1}', [
      rule.day === 'last' ? uiText('last day') : uiText('day {0}', [rule.day]),
      rule.time,
    ])
  return `${rule.days.length === 7 ? uiText('Daily') : rule.days.map((day) => uiText(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][day - 1])).join(', ')} · ${rule.time}`
}
