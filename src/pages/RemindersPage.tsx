import { useState, type FormEvent } from 'react'
import { createId } from '../domain/defaults'
import {
  formatReminderDate,
  isReminderDue,
  localToday,
} from '../domain/reminders'
import type { Reminder } from '../domain/types'
import { useAppStore } from '../store/AppStoreContext'

interface ReminderForm {
  title: string
  note: string
  dueDate: string
  flagged: boolean
}

const emptyForm: ReminderForm = {
  title: '',
  note: '',
  dueDate: '',
  flagged: true,
}

export function RemindersPage() {
  const { state, updateAccounting } = useAppStore()
  const companyId =
    state.accounting.activeCompanyId ?? state.accounting.companies[0]?.id ?? ''
  const [form, setForm] = useState<ReminderForm>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showCompleted, setShowCompleted] = useState(true)
  const today = localToday()

  const reminders = state.accounting.reminders
    .filter((reminder) => reminder.companyId === companyId)
    .filter((reminder) => showCompleted || !reminder.completedAt)
    .sort((left, right) => {
      if (!left.completedAt !== !right.completedAt) {
        return left.completedAt ? 1 : -1
      }
      const leftDate = left.dueDate || '9999-12-31'
      const rightDate = right.dueDate || '9999-12-31'
      return (
        leftDate.localeCompare(rightDate) ||
        right.createdAt.localeCompare(left.createdAt)
      )
    })

  function updateReminders(updater: (reminders: Reminder[]) => Reminder[]) {
    updateAccounting((current) => ({
      ...current,
      reminders: updater(current.reminders),
    }))
  }

  function patchReminder(id: string, patch: Partial<Reminder>) {
    updateReminders((items) =>
      items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    )
  }

  function resetForm() {
    setForm(emptyForm)
    setEditingId(null)
  }

  function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = form.title.trim()
    if (!title || !companyId) return
    const values = {
      title,
      note: form.note.trim(),
      dueDate: form.dueDate,
      flagged: form.flagged,
    }
    if (editingId) {
      patchReminder(editingId, values)
    } else {
      updateReminders((items) => [
        ...items,
        {
          id: createId('reminder'),
          companyId,
          completedAt: '',
          createdAt: new Date().toISOString(),
          ...values,
        },
      ])
    }
    resetForm()
  }

  function editReminder(reminder: Reminder) {
    setEditingId(reminder.id)
    setForm({
      title: reminder.title,
      note: reminder.note,
      dueDate: reminder.dueDate,
      flagged: reminder.flagged,
    })
  }

  function deleteReminder(reminder: Reminder) {
    if (!window.confirm(`Eliminare il promemoria «${reminder.title}»?`)) return
    updateReminders((items) => items.filter((item) => item.id !== reminder.id))
    if (editingId === reminder.id) resetForm()
  }

  return (
    <div className="page-stack">
      <header className="page-heading">
        <div>
          <span className="eyebrow">COSE DA FARE</span>
          <h1>Promemoria</h1>
          <p>
            Spunta «Da vedere» per contare il promemoria nel cerchietto rosso
            del menu. Con una data, viene contato solo da quel giorno in poi.
            Spunta «Eseguito» quando l’hai fatto: viene segnata la data.
          </p>
        </div>
      </header>

      <form className="panel" onSubmit={saveReminder}>
        <div className="panel-heading">
          <div>
            <h2>{editingId ? 'Modifica promemoria' : 'Nuovo promemoria'}</h2>
          </div>
        </div>
        <div className="form-grid reminder-form">
          <label className="reminder-title-field">
            Promemoria
            <input
              placeholder="Es. Fattura senza Venit dalla venditrice"
              required
              value={form.title}
              onChange={(event) =>
                setForm((current) => ({ ...current, title: event.target.value }))
              }
            />
          </label>
          <label>
            Data avviso (facoltativa)
            <input
              type="date"
              value={form.dueDate}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  dueDate: event.target.value,
                }))
              }
            />
          </label>
          <label className="checkbox-row">
            <input
              checked={form.flagged}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  flagged: event.target.checked,
                }))
              }
              type="checkbox"
            />
            Da vedere
          </label>
          <label className="reminder-note-field">
            Nota
            <textarea
              rows={3}
              value={form.note}
              onChange={(event) =>
                setForm((current) => ({ ...current, note: event.target.value }))
              }
            />
          </label>
        </div>
        <div className="form-actions">
          {editingId && (
            <button
              className="button button-secondary"
              onClick={resetForm}
              type="button"
            >
              Annulla
            </button>
          )}
          <button className="button button-primary" type="submit">
            {editingId ? 'Aggiorna' : 'Salva'}
          </button>
        </div>
      </form>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Elenco promemoria</h2>
          </div>
          <label className="checkbox-row">
            <input
              checked={showCompleted}
              onChange={(event) => setShowCompleted(event.target.checked)}
              type="checkbox"
            />
            Mostra eseguiti
          </label>
        </div>
        {reminders.length === 0 ? (
          <p className="settings-note">Nessun promemoria.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table reminder-table">
              <thead>
                <tr>
                  <th>Da vedere</th>
                  <th>Eseguito</th>
                  <th>Promemoria</th>
                  <th>Data avviso</th>
                  <th>Eseguito il</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {reminders.map((reminder) => {
                  const due =
                    reminder.flagged && isReminderDue(reminder, today)
                  return (
                    <tr
                      className={
                        reminder.completedAt
                          ? 'reminder-done'
                          : due
                            ? 'reminder-due'
                            : ''
                      }
                      key={reminder.id}
                    >
                      <td>
                        <input
                          aria-label="Da vedere"
                          checked={reminder.flagged}
                          disabled={Boolean(reminder.completedAt)}
                          onChange={(event) =>
                            patchReminder(reminder.id, {
                              flagged: event.target.checked,
                            })
                          }
                          type="checkbox"
                        />
                      </td>
                      <td>
                        <input
                          aria-label="Eseguito"
                          checked={Boolean(reminder.completedAt)}
                          onChange={(event) =>
                            patchReminder(reminder.id, {
                              completedAt: event.target.checked ? localToday() : '',
                            })
                          }
                          type="checkbox"
                        />
                      </td>
                      <td>
                        <strong>{reminder.title}</strong>
                        {reminder.note && (
                          <small className="reminder-note">{reminder.note}</small>
                        )}
                      </td>
                      <td>
                        {reminder.dueDate
                          ? formatReminderDate(reminder.dueDate)
                          : '—'}
                        {due && reminder.dueDate && (
                          <small className="reminder-alarm">Da fare!</small>
                        )}
                      </td>
                      <td>
                        {reminder.completedAt
                          ? formatReminderDate(reminder.completedAt)
                          : '—'}
                      </td>
                      <td className="row-actions">
                        <button
                          onClick={() => editReminder(reminder)}
                          type="button"
                        >
                          Modifica
                        </button>
                        <button
                          className="danger-text"
                          onClick={() => deleteReminder(reminder)}
                          type="button"
                        >
                          Elimina
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
