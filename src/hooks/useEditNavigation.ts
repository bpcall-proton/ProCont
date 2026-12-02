import { useEffect } from 'react'

const editLabel = /^modifica$/i
const finishLabel = /^(salva|aggiorna|annulla)/i
const rowSelector = 'tr, li, .record-card, [data-edit-row]'
const fieldSelector =
  'input:not([type="hidden"]):not([type="file"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)'
const errorSelector = '.form-error, .import-message'

interface PendingEdit {
  row: Element
  form: HTMLFormElement | null
}

function buttonLabel(button: HTMLElement) {
  return (button.getAttribute('aria-label') || button.textContent || '').trim()
}

function formSnapshot(form: HTMLFormElement) {
  return Array.from(
    form.querySelectorAll<HTMLInputElement>('input, select, textarea'),
  )
    .map((field) =>
      field.type === 'checkbox' || field.type === 'radio'
        ? String(field.checked)
        : field.value,
    )
    .join('\u0000')
}

function visibleForms(root: ParentNode) {
  return Array.from(root.querySelectorAll<HTMLFormElement>('form')).filter(
    (form) => form.getClientRects().length > 0,
  )
}

function nearestPrecedingForm(forms: HTMLFormElement[], target: Element) {
  const outside = forms.filter((form) => !form.contains(target))
  const preceding = outside.filter(
    (form) =>
      form.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  return preceding.at(-1) ?? outside[0] ?? null
}

function afterRender(callback: () => void) {
  window.requestAnimationFrame(() => window.requestAnimationFrame(callback))
}

function showEditForm(form: HTMLFormElement) {
  form.scrollIntoView({ behavior: 'smooth', block: 'start' })
  if (form.contains(document.activeElement)) return
  form.querySelector<HTMLElement>(fieldSelector)?.focus({ preventScroll: true })
}

function returnToRow(row: Element) {
  if (!row.isConnected) return
  row.scrollIntoView({ behavior: 'smooth', block: 'center' })
  row.classList.add('edit-return-highlight')
  window.setTimeout(() => row.classList.remove('edit-return-highlight'), 2000)
}

export function useEditNavigation() {
  useEffect(() => {
    let pending: PendingEdit | null = null

    function finishEdit(form: HTMLFormElement) {
      const edit = pending
      if (!edit || edit.form !== form) return
      window.setTimeout(() => {
        if (pending !== edit) return
        const error = form.isConnected
          ? form.querySelector(errorSelector)
          : null
        if (error?.textContent?.trim()) return
        pending = null
        returnToRow(edit.row)
      }, 150)
    }

    function handleClick(event: MouseEvent) {
      const button = (event.target as Element | null)?.closest('button')
      if (!button) return
      const label = buttonLabel(button)
      if (editLabel.test(label)) {
        const root = button.closest('main') ?? document
        const row = button.closest(rowSelector) ?? button
        const forms = visibleForms(root)
        const before = new Map(forms.map((form) => [form, formSnapshot(form)]))
        afterRender(() => {
          const current = visibleForms(root)
          const changed = current.find(
            (form) => before.get(form) !== formSnapshot(form),
          )
          const form = changed ?? nearestPrecedingForm(current, button)
          pending = { row, form }
          if (form) showEditForm(form)
        })
        return
      }
      if (!pending?.form || !pending.form.contains(button)) return
      if (button.type === 'submit') return
      if (finishLabel.test(label)) finishEdit(pending.form)
    }

    function handleSubmit(event: SubmitEvent) {
      const form = event.target
      if (form instanceof HTMLFormElement) finishEdit(form)
    }

    document.addEventListener('click', handleClick, true)
    document.addEventListener('submit', handleSubmit, true)
    return () => {
      document.removeEventListener('click', handleClick, true)
      document.removeEventListener('submit', handleSubmit, true)
    }
  }, [])
}
