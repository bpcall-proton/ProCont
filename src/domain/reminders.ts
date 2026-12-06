import type { Reminder } from './types'

export function localToday(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function isReminderDue(reminder: Reminder, today = localToday()) {
  return !reminder.completedAt && (!reminder.dueDate || reminder.dueDate <= today)
}

export function activeReminderCount(
  reminders: Reminder[],
  companyId: string | undefined,
  today = localToday(),
) {
  return reminders.filter(
    (reminder) =>
      reminder.companyId === companyId &&
      reminder.flagged &&
      isReminderDue(reminder, today),
  ).length
}

export function formatReminderDate(iso: string) {
  const [year, month, day] = iso.slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year}` : iso
}
