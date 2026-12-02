import { useState, type ChangeEvent } from 'react'
import { activeAccounting, money } from '../domain/accounting'
import { createId } from '../domain/defaults'
import {
  applyActCorrection,
  compareActs,
  readActFile,
  type ActFile,
  type ActIssue,
  type ActIssueKind,
} from '../domain/actVerification'
import type { AccountingSupplier } from '../domain/types'
import { useStoredFilters } from '../hooks/useStoredFilters'
import { useAppStore } from '../store/AppStoreContext'

interface LoadedActFile extends ActFile {
  id: string
  supplierId: string
}

const issueLabels: Record<ActIssueKind, string> = {
  'missing-in-program': 'Manca nel programma',
  'missing-in-act': "Manca nell'atto",
  'duplicate-in-program': 'Doppione nel programma',
  'duplicate-in-act': "Doppione nell'atto",
  number: 'Numero fattura diverso',
  date: 'Data diversa',
  total: 'Totale diverso',
  vat: 'TVA diversa',
}

function normalizedText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
}

function guessSupplier(file: ActFile, suppliers: AccountingSupplier[]) {
  const text = normalizedText(`${file.name} ${file.text}`)
  const compact = text.replace(/\s+/g, '')
  return (
    suppliers.find(
      (supplier) =>
        supplier.taxId.trim().length >= 6 &&
        compact.includes(supplier.taxId.replace(/\D/g, '')),
    ) ??
    suppliers
      .map((supplier) => ({
        supplier,
        name: normalizedText(supplier.name)
          .replace(/\b(srl|sa|sc|ii|ip|s r l)\b/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      }))
      .filter(({ name }) => name.length >= 3 && text.includes(name))
      .sort((left, right) => right.name.length - left.name.length)[0]
      ?.supplier
  )?.id ?? ''
}

export function ActVerificationPanel() {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const [filters, setFilters] = useStoredFilters(
    `accounting-act-verification:${data.company?.id ?? 'none'}`,
    { month: '' },
  )
  const [files, setFiles] = useState<LoadedActFile[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const month = filters.month

  async function uploadFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (selected.length === 0) return
    setBusy(true)
    setMessage(null)
    const loaded: LoadedActFile[] = []
    const failed: string[] = []
    for (const file of selected) {
      try {
        const act = await readActFile(file)
        loaded.push({
          ...act,
          id: createId('act-file'),
          supplierId: guessSupplier(act, data.suppliers),
        })
      } catch {
        failed.push(file.name)
      }
    }
    setFiles((current) => [...current, ...loaded])
    setBusy(false)
    setConfirming(false)
    if (failed.length > 0) {
      setMessage(`Impossibile leggere: ${failed.join(', ')}`)
    }
  }

  const supplierIds = [
    ...new Set(files.map((file) => file.supplierId).filter(Boolean)),
  ]
  const results = supplierIds.map((supplierId) => {
    const supplier = data.suppliers.find((item) => item.id === supplierId)
    const invoices = data.invoices.filter(
      (invoice) =>
        invoice.supplierId === supplierId &&
        !invoice.unregisteredPurchase &&
        (!month || invoice.date.slice(0, 7) === month),
    )
    const rows = files
      .filter((file) => file.supplierId === supplierId)
      .flatMap((file) => file.rows)
      .filter((row) => !month || row.date.slice(0, 7) === month)
    return {
      supplierId,
      supplierName: supplier?.name ?? 'Fornitore',
      rowCount: rows.length,
      invoiceCount: invoices.length,
      ...compareActs(invoices, rows),
    }
  })
  const issues: (ActIssue & { supplierName: string })[] = results.flatMap(
    (result) =>
      result.issues.map((issue) => ({
        ...issue,
        supplierName: result.supplierName,
      })),
  )
  const corrections = results.flatMap((result) => result.corrections)
  const unassigned = files.filter((file) => !file.supplierId).length

  function applyCorrections() {
    if (!confirming) {
      setConfirming(true)
      return
    }
    const byInvoice = new Map(
      corrections.map((correction) => [correction.invoiceId, correction]),
    )
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.map((invoice) => {
        const correction = byInvoice.get(invoice.id)
        return correction ? applyActCorrection(invoice, correction) : invoice
      }),
    }))
    setConfirming(false)
    setMessage(`Correzioni applicate a ${corrections.length} fatture.`)
  }

  return (
    <div className="page-stack act-verification">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">VERIFICA ATTI</span>
            <h2>Confronto con gli atti di verifica dei fornitori</h2>
            <p>
              Carica uno o più file Excel o PDF. Il programma confronta data,
              numero fattura, totale (imponibile + TVA) e TVA con le fatture
              registrate nel periodo selezionato.
            </p>
          </div>
        </div>
        <div className="act-verification-controls">
          <label>
            Mese
            <input
              type="month"
              value={month}
              onChange={(event) => {
                setFilters({ month: event.target.value })
                setConfirming(false)
              }}
            />
          </label>
          <label className="button button-primary act-upload">
            {busy ? 'Lettura in corso…' : 'Carica atti (Excel o PDF)'}
            <input
              accept=".xls,.xlsx,.ods,.csv,.pdf,application/pdf"
              disabled={busy}
              multiple
              onChange={(event) => void uploadFiles(event)}
              type="file"
            />
          </label>
          {files.length > 0 && (
            <button
              className="button button-secondary"
              onClick={() => {
                setFiles([])
                setMessage(null)
                setConfirming(false)
              }}
              type="button"
            >
              Svuota file
            </button>
          )}
        </div>
        {message && <p className="import-message">{message}</p>}
        {files.length > 0 && (
          <div className="act-file-list">
            {files.map((file) => (
              <div className="act-file" key={file.id}>
                <span>
                  <strong>{file.name}</strong>
                  <small>{file.rows.length} righe documento lette</small>
                </span>
                <select
                  aria-label={`Fornitore del file ${file.name}`}
                  value={file.supplierId}
                  onChange={(event) => {
                    const supplierId = event.target.value
                    setFiles((current) =>
                      current.map((item) =>
                        item.id === file.id ? { ...item, supplierId } : item,
                      ),
                    )
                    setConfirming(false)
                  }}
                >
                  <option value="">Scegli il fornitore</option>
                  {data.suppliers.map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
                </select>
                <button
                  className="danger-text"
                  onClick={() =>
                    setFiles((current) =>
                      current.filter((item) => item.id !== file.id),
                    )
                  }
                  type="button"
                >
                  Rimuovi
                </button>
              </div>
            ))}
          </div>
        )}
        {unassigned > 0 && (
          <p className="act-hint">
            Scegli il fornitore per {unassigned}{' '}
            {unassigned === 1 ? 'file non riconosciuto' : 'file non riconosciuti'}.
          </p>
        )}
      </section>

      {results.length > 0 && (
        <section className="panel">
          <div className="table-toolbar invoice-table-toolbar">
            <h2>Differenze ed errori ({issues.length})</h2>
            <button
              className="button button-primary"
              disabled={corrections.length === 0}
              onClick={applyCorrections}
              type="button"
            >
              {confirming
                ? `Conferma: correggi ${corrections.length} fatture`
                : `Applica correzioni (${corrections.length})`}
            </button>
          </div>
          <div className="act-summary">
            {results.map((result) => (
              <div key={result.supplierId}>
                <strong>{result.supplierName}</strong>
                <small>
                  Atto: {result.rowCount} documenti · Programma:{' '}
                  {result.invoiceCount} fatture · Coincidenti: {result.matched}{' '}
                  · Differenze: {result.issues.length}
                </small>
              </div>
            ))}
          </div>
          {issues.length === 0 ? (
            <div className="empty-state compact-empty">
              <strong>Nessuna differenza</strong>
              <span>Le fatture del periodo coincidono con gli atti.</span>
            </div>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Tipo</th>
                    <th>Fornitore</th>
                    <th>Nel programma</th>
                    <th>Nell'atto</th>
                    <th>Riferimento per cercarlo</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((issue) => (
                    <tr key={issue.id}>
                      <td>
                        <span className={`act-issue act-issue-${issue.kind}`}>
                          {issueLabels[issue.kind]}
                        </span>
                      </td>
                      <td>{issue.supplierName}</td>
                      <td>{issue.programValue}</td>
                      <td>{issue.actValue}</td>
                      <td>
                        <small>{issue.reference}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="act-hint">
            Se il totale (Debet) coincide, TVA e imponibile sono considerati
            corretti. Se è diverso, Applica correzioni imposta il totale
            dell'atto, la TVA dell'atto oppure il 20% scorporato dal totale, e
            l'imponibile = totale − TVA. Corregge anche numero e data; il nome
            del fornitore non viene modificato. Le fatture mancanti vanno inserite o
            controllate a mano. Totale atti nel periodo:{' '}
            {money(
              results.reduce(
                (sum, result) =>
                  sum +
                  files
                    .filter((file) => file.supplierId === result.supplierId)
                    .flatMap((file) => file.rows)
                    .filter((row) => !month || row.date.slice(0, 7) === month)
                    .reduce((rowSum, row) => rowSum + Math.abs(row.total), 0),
                0,
              ),
            )}
          </p>
        </section>
      )}
    </div>
  )
}
