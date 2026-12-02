import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { AttachmentItem } from '../components/AttachmentItem'
import { ActVerificationPanel } from './ActVerificationPanel'
import {
  activeAccounting,
  addDays,
  bestContactNameMatch,
  defaultPaymentTermsDays,
  expenseCategories,
  invoiceDueState,
  invoiceRemaining,
  markupPercentage,
  money,
  paymentMethods,
  productSalePrice,
  realTaking,
  roundMoney,
  sellerColorClass,
  splitVat,
  today,
} from '../domain/accounting'
import {
  attachmentAccept,
  downloadDataUrl,
  fileAttachmentDataUrl,
  isImageAttachment,
} from '../domain/attachments'
import { createId } from '../domain/defaults'
import {
  buildEfacturaCsv,
  csvDataUrl,
  efacturaSupplierGroups,
  missingIdno,
} from '../domain/efacturaCsv'
import { analyzeInvoiceImages } from '../domain/invoiceOcr'
import type {
  AccountantInvoice,
  AccountingExpense,
  AccountingInvoice,
  AccountingSeller,
  AccountingState,
  AccountingSupplier,
  AccountingTaking,
  ExpenseControlInvoice,
  ExpenseControlKind,
  InvoiceLine,
  PaymentMethod,
  Rental,
} from '../domain/types'
import { useStoredFilters } from '../hooks/useStoredFilters'
import { useAppStore } from '../store/AppStoreContext'

type Section =
  | 'invoices'
  | 'takings'
  | 'contacts'
  | 'expenses'
  | 'actVerification'

function numberValue(value: string) {
  const parsed = Number(value.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : 0
}

function amountExpression(value: string) {
  const expression = value
    .trim()
    .replace(/^=/, '')
    .replaceAll(',', '.')
    .replaceAll('×', '*')
    .replaceAll('÷', '/')
    .replace(/\s+/g, '')
  if (!expression) return 0

  let index = 0

  function parseExpression(): number | null {
    let value = parseTerm()
    if (value === null) return null
    while (expression[index] === '+' || expression[index] === '-') {
      const operator = expression[index]
      index += 1
      const right = parseTerm()
      if (right === null) return null
      value = operator === '+' ? value + right : value - right
    }
    return value
  }

  function parseTerm(): number | null {
    let value = parseFactor()
    if (value === null) return null
    while (expression[index] === '*' || expression[index] === '/') {
      const operator = expression[index]
      index += 1
      const right = parseFactor()
      if (right === null || (operator === '/' && right === 0)) return null
      value = operator === '*' ? value * right : value / right
    }
    return value
  }

  function parseFactor(): number | null {
    if (expression[index] === '+' || expression[index] === '-') {
      const operator = expression[index]
      index += 1
      const value = parseFactor()
      if (value === null) return null
      return operator === '-' ? -value : value
    }
    if (expression[index] === '(') {
      index += 1
      const value = parseExpression()
      if (value === null || expression[index] !== ')') return null
      index += 1
      return value
    }
    const match = expression.slice(index).match(/^(?:\d+\.?\d*|\.\d+)/)
    if (!match) return null
    index += match[0].length
    return Number(match[0])
  }

  const result = parseExpression()
  if (result === null || index !== expression.length || !Number.isFinite(result)) {
    return null
  }
  return roundMoney(result)
}

function filenamePart(value: string) {
  return (
    value
      .trim()
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'azienda'
  )
}

function cashBalanceByTaking(takings: AccountingTaking[]) {
  const balanceBySeller = new Map<string, number>()
  const balanceByTaking = new Map<string, number>()
  const orderedTakings = takings
    .map((taking, index) => ({ taking, index }))
    .sort(
      (left, right) =>
        left.taking.date.localeCompare(right.taking.date) ||
        right.index - left.index,
    )

  for (const { taking } of orderedTakings) {
    const sellerName = taking.sellerName.trim().toLocaleLowerCase()
    const sellerKey = taking.sellerId
      ? `id:${taking.sellerId}`
      : `name:${sellerName || 'non-assegnato'}`
    const realTotal = Number.isFinite(taking.realTotal)
      ? Math.max(0, taking.realTotal)
      : 0
    const pos = Number.isFinite(taking.pos) ? taking.pos : 0
    const withdrawal = Number.isFinite(taking.withdrawal)
      ? taking.withdrawal
      : 0
    const unregisteredGoods = Number.isFinite(taking.unregisteredGoods)
      ? taking.unregisteredGoods
      : 0
    const balance = roundMoney(
      (balanceBySeller.get(sellerKey) ?? 0) +
        realTotal -
        pos -
        withdrawal -
        unregisteredGoods,
    )
    balanceBySeller.set(sellerKey, balance)
    balanceByTaking.set(taking.id, balance)
  }

  return balanceByTaking
}

function mutateCompany(
  state: AccountingState,
  updater: (activeId: string) => AccountingState,
) {
  const activeId =
    state.companies.find((company) => company.id === state.activeCompanyId)
      ?.id ??
    state.companies[0]?.id ??
    null
  if (!activeId) return state
  const updated = updater(activeId)
  return updated.activeCompanyId === activeId
    ? updated
    : { ...updated, activeCompanyId: activeId }
}

interface AccountingPageProps {
  onOpenInvoiceArchive: () => void
  onOpenTakingsArchive: () => void
}

export function AccountingPage({
  onOpenInvoiceArchive,
  onOpenTakingsArchive,
}: AccountingPageProps) {
  const {
    state,
    setActiveAccountingCompany,
    addAccountingCompany,
  } = useAppStore()
  const [section, setSection] = useState<Section>('invoices')
  const [expenseControlKind, setExpenseControlKind] =
    useState<ExpenseControlKind | null>(null)
  const [companyName, setCompanyName] = useState('')
  const [companyError, setCompanyError] = useState<string | null>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const stickyHeaderRef = useRef<HTMLDivElement>(null)
  const active = activeAccounting(state.accounting)

  useEffect(() => {
    const page = pageRef.current
    const header = stickyHeaderRef.current
    if (!page || !header) return

    const updateOffset = () => {
      page.style.setProperty(
        '--accounting-sticky-offset',
        `${header.offsetHeight}px`,
      )
    }

    updateOffset()
    const observer = new ResizeObserver(updateOffset)
    observer.observe(header)
    return () => observer.disconnect()
  }, [expenseControlKind])

  function addCompany(event: FormEvent) {
    event.preventDefault()
    const name = companyName.trim()
    if (!name) return
    const result = addAccountingCompany({
      name,
      taxId: '',
      city: '',
      notes: '',
      seasonEndDate: null,
    })
    setCompanyError(result.error ?? null)
    if (result.ok) setCompanyName('')
  }

  if (expenseControlKind) {
    return (
      <ExpenseControlPage
        kind={expenseControlKind}
        onBack={() => setExpenseControlKind(null)}
      />
    )
  }

  return (
    <div className="page-stack accounting-page" ref={pageRef}>
      <div className="accounting-sticky-header" ref={stickyHeaderRef}>
        <header className="page-heading accounting-heading">
          <div>
            <span className="eyebrow">GESTIONE COMPLETA</span>
            <h1>Contabilità manuale</h1>
            <p>
              Tutte le funzioni della precedente Contabilità Pro, nello stesso
              archivio dei documenti automatici.
            </p>
          </div>
          <div className="accounting-heading-actions">
            <div className="accounting-archive-actions">
              <button
                className="button button-primary"
                onClick={onOpenInvoiceArchive}
                type="button"
              >
                Archivio fatture
              </button>
              <button
                className="button button-primary"
                onClick={onOpenTakingsArchive}
                type="button"
              >
                Incassi
              </button>
            </div>
            <div className="company-switcher">
              <select
                aria-label="Azienda contabile attiva"
                onChange={(event) =>
                  setActiveAccountingCompany(event.target.value)
                }
                value={state.accounting.activeCompanyId ?? ''}
              >
                {state.accounting.companies.map((company) => (
                  <option key={company.id} value={company.id}>
                    {company.name}
                  </option>
                ))}
              </select>
              <form onSubmit={addCompany}>
                <input
                  onChange={(event) => setCompanyName(event.target.value)}
                  placeholder="Nuova azienda"
                  value={companyName}
                />
                <button className="button button-secondary" type="submit">
                  Aggiungi
                </button>
              </form>
              {companyError && <p className="import-message">{companyError}</p>}
            </div>
          </div>
        </header>

        <nav className="section-tabs" aria-label="Sezioni contabili">
          {[
            ['invoices', 'Fatture'],
            ['takings', 'Incassi'],
            ['contacts', 'Venditori e fornitori'],
            ['expenses', 'Spese, affitti e contabile'],
            ['actVerification', 'Verifica Atti'],
          ].map(([id, label]) => (
            <button
              className={section === id ? 'active' : ''}
              key={id}
              onClick={() => setSection(id as Section)}
              type="button"
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      {!active.company ? (
        <div className="panel empty-state">
          <strong>Aggiungi un'azienda contabile</strong>
          <span>Serve per registrare fatture, incassi e spese.</span>
        </div>
      ) : (
        <>
          {section === 'invoices' && (
            <InvoicesPanel key={active.company.id} />
          )}
          {section === 'takings' && <TakingsPanel />}
          {section === 'contacts' && <ContactsPanel />}
          {section === 'expenses' && (
            <ExpensesPanel onOpenControl={setExpenseControlKind} />
          )}
          {section === 'actVerification' && (
            <ActVerificationPanel key={active.company.id} />
          )}
        </>
      )}
    </div>
  )
}

const emptyInvoice = {
  number: '',
  supplierId: '',
  sellerId: '',
  description: '',
  category: 'Acquisti',
  taxableAmount: '',
  vat: '',
  theoreticalRevenue: '',
  unregisteredGoods: '',
  date: today(),
  settled: false,
  unregisteredPurchase: false,
}

const emptyInvoiceLine = {
  productId: '',
  description: '',
  quantity: '1',
  unitPurchaseCostInclVat: '',
  unitSalePriceInclVat: '',
}

interface InvoicesPanelProps {
  archiveOnly?: boolean
}

function RowDeleteButton({
  label = 'Elimina',
  onConfirm,
}: {
  label?: string
  onConfirm: () => void
}) {
  const [confirming, setConfirming] = useState(false)

  function confirm(event: MouseEvent<HTMLButtonElement>) {
    event.currentTarget.blur()
    if (!confirming) {
      setConfirming(true)
      return
    }
    onConfirm()
    window.requestAnimationFrame(() => window.focus())
  }

  return (
    <>
      <button
        className={`danger-text${confirming ? ' delete-confirming' : ''}`}
        onClick={confirm}
        type="button"
      >
        {confirming ? 'Conferma' : label}
      </button>
      {confirming && (
        <button onClick={() => setConfirming(false)} type="button">
          Annulla
        </button>
      )}
    </>
  )
}

export function InvoicesPanel({
  archiveOnly = false,
}: InvoicesPanelProps) {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const invoiceFilterDefaults = {
    status: 'all' as 'all' | 'open' | 'paid',
    supplierId: '',
    sellerId: '',
    month: '',
  }
  const [invoiceFilters, setInvoiceFilters] = useStoredFilters(
    `accounting-invoice-filters:${data.company?.id ?? 'none'}`,
    invoiceFilterDefaults,
  )
  const [form, setForm] = useState(() => ({ ...emptyInvoice }))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [repeatSupplier, setRepeatSupplier] = useState(false)
  const [repeatSeller, setRepeatSeller] = useState(false)
  const [repeatDate, setRepeatDate] = useState(false)
  const [lines, setLines] = useState<InvoiceLine[]>([])
  const [lineForm, setLineForm] = useState(emptyInvoiceLine)
  const [verificationIncluded, setVerificationIncluded] = useState(false)
  const [verificationImages, setVerificationImages] = useState<string[]>([])
  const [verificationOcrText, setVerificationOcrText] = useState('')
  const [verificationOcrConfidence, setVerificationOcrConfidence] = useState<
    number | null
  >(null)
  const [verificationBusy, setVerificationBusy] = useState(false)
  const [verificationMessage, setVerificationMessage] = useState<string | null>(
    null,
  )
  const invoiceFormRef = useRef<HTMLFormElement>(null)
  const submitAfterValidationRef = useRef(false)
  const dateInputRef = useRef<HTMLInputElement>(null)
  const supplierInputRef = useRef<HTMLSelectElement>(null)
  const sellerInputRef = useRef<HTMLSelectElement>(null)
  const taxableAmountInputRef = useRef<HTMLInputElement>(null)
  const theoreticalRevenueInputRef = useRef<HTMLInputElement>(null)
  const filter = invoiceFilters.status
  const supplierFilter = invoiceFilters.supplierId
  const sellerFilter = invoiceFilters.sellerId
  const monthFilter = invoiceFilters.month
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([])
  const [attachmentInvoiceId, setAttachmentInvoiceId] =
    useState<string | null>(null)
  const [includePaidInInvoiceSelection, setIncludePaidInInvoiceSelection] =
    useState(false)
  const [paymentTarget, setPaymentTarget] =
    useState<AccountingInvoice | null>(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today())
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('Bonifico')
  const attachmentInvoice = data.invoices.find(
    (invoice) => invoice.id === attachmentInvoiceId,
  )
  const [efacturaSupplierKeys, setEfacturaSupplierKeys] = useState<
    string[] | null
  >(null)
  const [advanceSupplier, setAdvanceSupplier] = useState('')
  const [advanceAmount, setAdvanceAmount] = useState('')
  const currentPaymentTarget = paymentTarget
    ? data.invoices.find((invoice) => invoice.id === paymentTarget.id) ??
      paymentTarget
    : null
  const activeSupplierFilter = data.suppliers.some(
    (supplier) => supplier.id === supplierFilter,
  )
    ? supplierFilter
    : ''
  const activeSellerFilter = data.sellers.some(
    (seller) => seller.id === sellerFilter,
  )
    ? sellerFilter
    : ''

  const invoices = useMemo(
    () =>
      [...data.invoices]
        .filter((invoice) =>
          filter === 'paid'
            ? invoice.settled
            : filter === 'open'
              ? !invoice.settled
              : true,
        )
        .filter(
          (invoice) =>
            !activeSupplierFilter ||
            invoice.supplierId === activeSupplierFilter,
        )
        .filter(
          (invoice) =>
            !activeSellerFilter || invoice.sellerId === activeSellerFilter,
        )
        .filter(
          (invoice) =>
            !monthFilter || invoice.date.slice(0, 7) === monthFilter,
        )
        .sort((left, right) => right.date.localeCompare(left.date)),
    [
      activeSellerFilter,
      activeSupplierFilter,
      data.invoices,
      filter,
      monthFilter,
    ],
  )
  const total = invoices.reduce((sum, item) => sum + item.total, 0)
  const paid = invoices.reduce(
    (sum, item) => sum + (item.settled ? item.total : item.paidAmount),
    0,
  )
  const theoretical = invoices.reduce(
    (sum, item) => sum + item.theoreticalRevenue,
    0,
  )
  const selectedInvoices = invoices.filter(
    (invoice) =>
      selectedInvoiceIds.includes(invoice.id) &&
      (includePaidInInvoiceSelection || !invoice.settled),
  )
  const selectedInvoiceTotal = selectedInvoices.reduce(
    (sum, invoice) => sum + invoice.total,
    0,
  )
  const selectedInvoiceRevenue = selectedInvoices.reduce(
    (sum, invoice) => sum + invoice.theoreticalRevenue,
    0,
  )
  const filteredSupplierDebt = invoices.reduce(
    (sum, invoice) => sum + invoiceRemaining(invoice),
    0,
  )
  const filteredSupplier = data.suppliers.find(
    (supplier) => supplier.id === activeSupplierFilter,
  )
  const selectableInvoiceIds = invoices
    .filter((invoice) => includePaidInInvoiceSelection || !invoice.settled)
    .map((invoice) => invoice.id)
  const allVisibleInvoicesSelected =
    selectableInvoiceIds.length > 0 &&
    selectableInvoiceIds.every((id) => selectedInvoiceIds.includes(id))
  const invoiceTotal = roundMoney(
    numberValue(form.taxableAmount) + numberValue(form.vat),
  )
  const lineRevenue = roundMoney(
    lines.reduce((sum, line) => sum + line.saleTotalInclVat, 0),
  )
  const invoiceRevenue =
    lines.length > 0 ? lineRevenue : numberValue(form.theoreticalRevenue)
  const invoiceMarkup = markupPercentage(invoiceTotal, invoiceRevenue)
  const selectedSupplier = data.suppliers.find(
    (supplier) => supplier.id === form.supplierId,
  )
  const editingInvoice = data.invoices.find(
    (invoice) => invoice.id === editingId,
  )
  const preservesDocumentedInvoice =
    editingInvoice?.supplierId === form.supplierId &&
    editingInvoice.total > 0
  const automaticCashPurchase =
    (selectedSupplier?.cashUnregisteredByDefault ?? false) &&
    !preservesDocumentedInvoice
  const unregisteredPurchase =
    automaticCashPurchase || form.unregisteredPurchase
  const verificationSettings = data.verificationSettings
  const verificationAvailable =
    verificationSettings?.enabled === true &&
    verificationSettings.sellerIds.includes(form.sellerId)

  async function analyzeVerificationPhotos(attachments = verificationImages) {
    const images = attachments.filter(isImageAttachment)
    if (images.length === 0) {
      setVerificationMessage('Carica almeno una foto della fattura.')
      return
    }
    if (data.products.every((product) => !product.code.trim())) {
      setVerificationMessage(
        'Inserisci prima i codici nella pagina Prodotti.',
      )
      return
    }
    setVerificationBusy(true)
    setVerificationMessage('Analisi della fattura in corso...')
    try {
      const result = await analyzeInvoiceImages(images, data.products)
      setVerificationOcrText(result.text)
      setVerificationOcrConfidence(result.confidence)
      if (result.date) {
        setForm((current) => ({ ...current, date: result.date ?? current.date }))
      }
      if (result.invoiceNumber) {
        setForm((current) => ({
          ...current,
          number: result.invoiceNumber,
        }))
      }
      if (result.lines.length > 0) {
        setLines(result.lines)
        setVerificationMessage(
          `${result.lines.length} prodotti riconosciuti. Controlla quantità e valori prima di salvare.`,
        )
      } else {
        setVerificationMessage(
          'Nessun codice prodotto riconosciuto: inserisci le righe manualmente.',
        )
      }
    } catch {
      setVerificationMessage(
        'Analisi non riuscita. Le foto restano salvabili e puoi inserire le quantità manualmente.',
      )
    } finally {
      setVerificationBusy(false)
    }
  }

  async function uploadVerificationImages(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    const attachments = await Promise.all(files.map(fileAttachmentDataUrl))
    const combinedAttachments = [...verificationImages, ...attachments]
    setVerificationImages(combinedAttachments)
    setVerificationOcrText('')
    setVerificationOcrConfidence(null)
    setVerificationMessage(
      `${combinedAttachments.length} allegati pronti. Saranno conservati nell’archivio JSON dell’azienda.`,
    )
    if (verificationIncluded) {
      await analyzeVerificationPhotos(combinedAttachments)
    }
    event.target.value = ''
  }

  function selectInvoiceSupplier(supplierId: string) {
    const supplier = data.suppliers.find((item) => item.id === supplierId)
    setForm((current) => {
      const previousSupplier = data.suppliers.find(
        (item) => item.id === current.supplierId,
      )
      return {
        ...current,
        supplierId,
        settled:
          supplier?.cashUnregisteredByDefault ||
          supplier?.paidOnDeliveryByDefault
            ? true
            : previousSupplier?.cashUnregisteredByDefault ||
                previousSupplier?.paidOnDeliveryByDefault
              ? false
              : current.settled,
        vat: supplier?.cashUnregisteredByDefault ? '' : current.vat,
      }
    })
  }

  function handleInvoiceEnter(event: KeyboardEvent<HTMLFormElement>) {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return
    }
    const target = event.target
    if (
      !(target instanceof HTMLInputElement) &&
      !(target instanceof HTMLSelectElement)
    ) {
      return
    }
    if (!target.matches('[data-invoice-entry]')) return

    event.preventDefault()
    const invoiceForm = invoiceFormRef.current
    if (!invoiceForm) return
    if (submitAfterValidationRef.current) {
      invoiceForm.requestSubmit()
      return
    }

    const fields = Array.from(
      invoiceForm.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        '[data-invoice-entry]',
      ),
    ).filter((field) => !field.disabled)
    const nextField = fields[fields.indexOf(target) + 1]
    if (nextField) {
      nextField.focus()
      return
    }

    submitAfterValidationRef.current = true
    invoiceForm.requestSubmit()
  }

  function selectProduct(productId: string) {
    const product = data.products.find((item) => item.id === productId)
    if (!product) {
      setLineForm({ ...emptyInvoiceLine, productId })
      return
    }
    setLineForm({
      productId,
      description: product.name,
      quantity: '1',
      unitPurchaseCostInclVat: String(product.purchaseCostInclVat),
      unitSalePriceInclVat:
        product.pricingMode === 'manual'
          ? ''
          : String(productSalePrice(product)),
    })
    if (product.supplierId) {
      selectInvoiceSupplier(product.supplierId)
    }
  }

  function addInvoiceLine() {
    const quantity = Math.max(0, numberValue(lineForm.quantity))
    const unitPurchaseCostInclVat = numberValue(
      lineForm.unitPurchaseCostInclVat,
    )
    const unitSalePriceInclVat = numberValue(lineForm.unitSalePriceInclVat)
    if (!lineForm.description.trim() || quantity <= 0) return
    const purchaseTotalInclVat = roundMoney(
      quantity * unitPurchaseCostInclVat,
    )
    const saleTotalInclVat = roundMoney(quantity * unitSalePriceInclVat)
    const product = data.products.find(
      (item) => item.id === lineForm.productId,
    )
    setLines((current) => [
      ...current,
      {
        id: createId('invoice-line'),
        productId: product?.id ?? null,
        productCode: product?.code ?? '',
        description: lineForm.description.trim(),
        quantity,
        unit: product?.unit ?? 'pz',
        unitPurchaseCostInclVat,
        unitSalePriceInclVat,
        purchaseTotalInclVat,
        saleTotalInclVat,
        markupPercent: markupPercentage(
          purchaseTotalInclVat,
          saleTotalInclVat,
        ),
      },
    ])
    setLineForm(emptyInvoiceLine)
  }

  function resetInvoiceForm() {
    submitAfterValidationRef.current = false
    setEditingId(null)
    setForm({ ...emptyInvoice, date: today() })
    setLines([])
    setLineForm(emptyInvoiceLine)
    setVerificationIncluded(false)
    setVerificationImages([])
    setVerificationOcrText('')
    setVerificationOcrConfidence(null)
    setVerificationMessage(null)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    submitAfterValidationRef.current = false
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        const supplier = current.suppliers.find(
          (item) => item.id === form.supplierId,
        )
        const seller = current.sellers.find(
          (item) => item.id === form.sellerId,
        )
        const previous = current.invoices.find(
          (item) => item.id === editingId,
        )
        const cashUnregistered =
          form.unregisteredPurchase ||
          ((supplier?.cashUnregisteredByDefault ?? false) &&
            !(
              previous?.supplierId === form.supplierId &&
              previous.total > 0
            ))
        const storedTotal = cashUnregistered ? 0 : invoiceTotal
        const storedUnregisteredGoods = cashUnregistered
          ? invoiceTotal
          : numberValue(form.unregisteredGoods)
        const settled = cashUnregistered || form.settled
        const storedVerificationIncluded = verificationAvailable
          ? verificationIncluded
          : previous?.verificationIncluded ?? false
        const invoice: AccountingInvoice = {
          id: editingId ?? createId('invoice'),
          companyId,
          number: form.number.trim(),
          supplierId: supplier?.id ?? null,
          supplierName: supplier?.name ?? '',
          sellerId: seller?.id ?? null,
          sellerName: seller?.name ?? '',
          description: form.description.trim(),
          category: form.category,
          taxableAmount: cashUnregistered
            ? 0
            : numberValue(form.taxableAmount),
          vat: cashUnregistered ? 0 : numberValue(form.vat),
          theoreticalRevenue: invoiceRevenue,
          unregisteredGoods: storedUnregisteredGoods,
          unregisteredPurchase: cashUnregistered,
          total: storedTotal,
          markupPercent: invoiceMarkup,
          lines,
          date: form.date,
          dueDate: addDays(
            form.date,
            supplier?.paymentTermsDays ?? defaultPaymentTermsDays,
          ),
          settled,
          paidAmount: settled
            ? storedTotal
            : previous?.paidAmount ?? 0,
          payments: previous?.payments ?? [],
          paymentDate: settled
            ? previous?.paymentDate ?? form.date
            : previous?.paymentDate ?? null,
          paymentMethod: settled
            ? previous?.paymentMethod ??
              (cashUnregistered ? 'Contanti' : 'Bonifico')
            : previous?.paymentMethod ?? null,
          verificationIncluded: storedVerificationIncluded,
          verificationImages,
          verificationOcrText,
          verificationOcrConfidence,
        }
        return {
          ...current,
          invoices: editingId
            ? current.invoices.map((item) =>
                item.id === editingId ? invoice : item,
              )
            : [invoice, ...current.invoices],
        }
      }),
    )
    const nextForm = editingId
      ? { ...emptyInvoice, date: today() }
      : {
          ...emptyInvoice,
          supplierId: repeatSupplier ? form.supplierId : '',
          sellerId: repeatSeller ? form.sellerId : '',
          date: repeatDate ? form.date : today(),
          settled:
            repeatSupplier &&
            (automaticCashPurchase ||
              (selectedSupplier?.paidOnDeliveryByDefault ?? false)),
        }
    setEditingId(null)
    setForm(nextForm)
    setLines([])
    setLineForm(emptyInvoiceLine)
    setVerificationIncluded(false)
    setVerificationImages([])
    setVerificationOcrText('')
    setVerificationOcrConfidence(null)
    setVerificationMessage(null)
    if (!editingId) {
      window.requestAnimationFrame(() => {
        const nextInput = !repeatDate
          ? dateInputRef.current
          : !repeatSeller
            ? sellerInputRef.current
            : !repeatSupplier
              ? supplierInputRef.current
              : taxableAmountInputRef.current
        nextInput?.focus()
      })
    }
  }

  function edit(invoice: AccountingInvoice) {
    submitAfterValidationRef.current = false
    const vat = invoice.vat ?? 0
    const cashUnregistered =
      invoice.unregisteredPurchase ??
      (invoice.total === 0 && invoice.unregisteredGoods > 0)
    const taxableAmount =
      cashUnregistered && invoice.total === 0
        ? invoice.unregisteredGoods
        : (invoice.taxableAmount ?? 0) === 0 && vat === 0 && invoice.total > 0
        ? invoice.total
        : invoice.taxableAmount
    setEditingId(invoice.id)
    setForm({
      number: invoice.number,
      supplierId: invoice.supplierId ?? '',
      sellerId: invoice.sellerId ?? '',
      description: invoice.description,
      category: invoice.category,
      taxableAmount: String(taxableAmount),
      vat: String(vat),
      theoreticalRevenue: String(invoice.theoreticalRevenue),
      unregisteredGoods: String(invoice.unregisteredGoods),
      date: invoice.date,
      settled: invoice.settled,
      unregisteredPurchase: cashUnregistered,
    })
    setLines(invoice.lines)
    setVerificationIncluded(invoice.verificationIncluded)
    setVerificationImages(invoice.verificationImages)
    setVerificationOcrText(invoice.verificationOcrText)
    setVerificationOcrConfidence(invoice.verificationOcrConfidence)
    setVerificationMessage(
      invoice.verificationIncluded
        ? 'Dati di verifica caricati. Puoi correggerli e salvare.'
        : null,
    )
    window.requestAnimationFrame(() => {
      invoiceFormRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      })
      dateInputRef.current?.focus({ preventScroll: true })
    })
  }

  function remove(id: string) {
    setSelectedInvoiceIds((current) =>
      current.filter((invoiceId) => invoiceId !== id),
    )
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.filter((item) => item.id !== id),
    }))
  }

  function toggleInvoiceSelection(id: string) {
    setSelectedInvoiceIds((current) =>
      current.includes(id)
        ? current.filter((invoiceId) => invoiceId !== id)
        : [...current, id],
    )
  }

  function toggleAllVisibleInvoices() {
    const selectableIds = new Set(selectableInvoiceIds)
    setSelectedInvoiceIds((current) =>
      allVisibleInvoicesSelected
        ? current.filter((id) => !selectableIds.has(id))
        : [...new Set([...current, ...selectableInvoiceIds])],
    )
  }

  function resetInvoiceSelection() {
    setSelectedInvoiceIds([])
  }

  function togglePaidInvoiceSelectionMode() {
    setIncludePaidInInvoiceSelection((current) => !current)
    resetInvoiceSelection()
  }

  function toggleInvoicePaid(invoiceId: string) {
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.map((invoice) => {
        if (invoice.id !== invoiceId) return invoice
        const settled = !invoice.settled
        const recordedPayments = invoice.payments.reduce(
          (sum, payment) => sum + payment.amount,
          0,
        )
        return {
          ...invoice,
          settled,
          paidAmount: settled
            ? invoice.total
            : Math.min(invoice.total, recordedPayments),
          paymentDate: settled ? invoice.paymentDate ?? today() : null,
        }
      }),
    }))
  }

  function addPayment(event: FormEvent) {
    event.preventDefault()
    if (!currentPaymentTarget) return
    const amount = numberValue(paymentAmount)
    if (amount <= 0) return
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.map((invoice) => {
        if (invoice.id !== currentPaymentTarget.id) return invoice
        const applied = Math.min(amount, invoiceRemaining(invoice))
        const paidAmount = Math.min(invoice.total, invoice.paidAmount + applied)
        const settled = paidAmount >= invoice.total - 0.001
        return {
          ...invoice,
          paidAmount,
          settled,
          payments: [
            ...invoice.payments,
            {
              id: createId('payment'),
              date: paymentDate,
              amount: applied,
              method: paymentMethod,
            },
          ],
          paymentDate: settled ? paymentDate : invoice.paymentDate,
          paymentMethod,
        }
      }),
    }))
    setPaymentTarget(null)
    setPaymentAmount('')
  }

  function removePayment(invoiceId: string, paymentId: string) {
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.map((invoice) => {
        if (invoice.id !== invoiceId) return invoice
        const payments = invoice.payments.filter(
          (payment) => payment.id !== paymentId,
        )
        const paidAmount = Math.min(
          invoice.total,
          payments.reduce((sum, payment) => sum + payment.amount, 0),
        )
        const settled = paidAmount >= invoice.total - 0.001
        const latestPayment = payments[payments.length - 1]
        return {
          ...invoice,
          payments,
          paidAmount,
          settled,
          paymentDate: settled ? latestPayment?.date ?? null : null,
          paymentMethod: latestPayment?.method ?? null,
        }
      }),
    }))
  }

  function clearRecordedPayment(invoiceId: string) {
    updateAccounting((current) => ({
      ...current,
      invoices: current.invoices.map((invoice) =>
        invoice.id === invoiceId
          ? {
              ...invoice,
              payments: [],
              paidAmount: 0,
              settled: false,
              paymentDate: null,
              paymentMethod: null,
            }
          : invoice,
      ),
    }))
  }

  function distributeAdvance(event: FormEvent) {
    event.preventDefault()
    let remaining = numberValue(advanceAmount)
    if (!advanceSupplier || remaining <= 0) return
    updateAccounting((current) => {
      const eligible = current.invoices
        .filter(
          (invoice) =>
            invoice.companyId === current.activeCompanyId &&
            invoice.supplierId === advanceSupplier &&
            !invoice.settled,
        )
        .sort((left, right) => left.date.localeCompare(right.date))
      const updated = new Map<string, AccountingInvoice>()
      for (const invoice of eligible) {
        if (remaining <= 0.001) break
        const applied = Math.min(remaining, invoiceRemaining(invoice))
        if (applied <= 0) continue
        const paidAmount = Math.min(invoice.total, invoice.paidAmount + applied)
        const settled = paidAmount >= invoice.total - 0.001
        updated.set(invoice.id, {
          ...invoice,
          paidAmount,
          settled,
          payments: [
            ...invoice.payments,
            {
              id: createId('payment'),
              date: today(),
              amount: applied,
              method: 'Bonifico',
            },
          ],
          paymentDate: settled ? today() : invoice.paymentDate,
          paymentMethod: 'Bonifico',
        })
        remaining -= applied
      }
      return {
        ...current,
        invoices: current.invoices.map(
          (invoice) => updated.get(invoice.id) ?? invoice,
        ),
      }
    })
    setAdvanceAmount('')
  }

  const efacturaInvoices = useMemo(
    () =>
      [...data.invoices]
        .filter(
          (invoice) => !monthFilter || invoice.date.slice(0, 7) === monthFilter,
        )
        .sort((left, right) => right.date.localeCompare(left.date)),
    [data.invoices, monthFilter],
  )
  const efacturaGroups = efacturaSupplierKeys
    ? efacturaSupplierGroups(efacturaInvoices, data.suppliers)
    : []

  function openEfacturaExport() {
    setEfacturaSupplierKeys(
      efacturaSupplierGroups(efacturaInvoices, data.suppliers).map(
        (group) => group.key,
      ),
    )
  }

  function toggleEfacturaSupplier(key: string) {
    setEfacturaSupplierKeys((current) =>
      current?.includes(key)
        ? current.filter((item) => item !== key)
        : [...(current ?? []), key],
    )
  }

  async function downloadEfacturaCsv() {
    if (!efacturaSupplierKeys?.length) return
    const content = buildEfacturaCsv(
      efacturaInvoices,
      data.suppliers,
      new Set(efacturaSupplierKeys),
    )
    const filename = `efactura-${filenamePart(data.company?.name ?? '')}-${monthFilter || 'tutti-i-mesi'}.csv`
    await downloadDataUrl(csvDataUrl(content, filename), filename)
    setEfacturaSupplierKeys(null)
  }

  async function exportInvoicesExcel() {
    const XLSX = await import('xlsx')
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        invoices.map((invoice) => ({
          Data: invoice.date,
          Numero: invoice.number,
          Fornitore: invoice.supplierName,
          Venditore: invoice.sellerName,
          Descrizione: invoice.description,
          Categoria: invoice.category,
          Imponibile: invoice.taxableAmount,
          IVA: invoice.vat,
          Totale: invoice.total,
          Venit: invoice.theoreticalRevenue,
          'Merce senza fattura': invoice.unregisteredGoods,
          Nero: invoice.unregisteredPurchase ? 'Sì' : 'No',
          'Ricarico %': invoice.markupPercent,
          Pagata: invoice.settled ? 'Sì' : 'No',
          Residuo: invoiceRemaining(invoice),
          Scadenza: invoice.dueDate,
        })),
      ),
      'Fatture',
    )
    XLSX.writeFile(
      workbook,
      `fatture-${filenamePart(data.company?.name ?? '')}-${new Date().toISOString().slice(0, 10)}.xlsx`,
    )
  }

  return (
    <>
      {!archiveOnly && (
        <section className="stats-strip">
          <div><span>Totale fatture</span><strong>{money(total)}</strong></div>
          <div><span>Pagato</span><strong>{money(paid)}</strong></div>
          <div><span>Residuo</span><strong>{money(total - paid)}</strong></div>
          <div><span>Venit previsto</span><strong>{money(theoretical)}</strong></div>
        </section>
      )}

      <form
        className={`panel accounting-form${archiveOnly ? ' archive-invoice-entry-compact' : ''}`}
        onInvalidCapture={() => {
          submitAfterValidationRef.current = true
        }}
        onKeyDown={handleInvoiceEnter}
        onSubmit={submit}
        ref={invoiceFormRef}
      >
        <div className="panel-heading invoice-form-heading">
          <div className="invoice-form-title">
            <div>
              <span className="eyebrow">INSERIMENTO MANUALE</span>
              <h2>{editingId ? 'Modifica fattura' : 'Nuova fattura'}</h2>
            </div>
            <button className="button button-primary" type="submit">
              {editingId ? 'Salva modifiche' : 'Registra fattura'}
            </button>
          </div>
          <div className="invoice-entry-shortcuts">
            {!editingId && (
              <div className="invoice-entry-options">
                <label className="checkbox-row">
                  <input
                    checked={repeatDate}
                    onChange={(event) => {
                      setRepeatDate(event.target.checked)
                      if (event.target.checked) setRepeatSeller(true)
                    }}
                    type="checkbox"
                  />
                  Mantieni ultima data
                </label>
                <label className="checkbox-row">
                  <input
                    checked={repeatSeller}
                    onChange={(event) =>
                      setRepeatSeller(event.target.checked)
                    }
                    type="checkbox"
                  />
                  Riparti da venditore
                </label>
                <label className="checkbox-row">
                  <input
                    checked={repeatSupplier}
                    onChange={(event) =>
                      setRepeatSupplier(event.target.checked)
                    }
                    type="checkbox"
                  />
                  Riparti da fornitore
                </label>
              </div>
            )}
            <button
              className="button button-secondary"
              onClick={resetInvoiceForm}
              type="button"
            >
              Reset dati
            </button>
          </div>
        </div>
        <div className="form-grid accounting-fields">
          <label>Data<input data-invoice-entry ref={dateInputRef} type="date" required value={form.date} onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))} /></label>
          <label>Venditore<select data-invoice-entry ref={sellerInputRef} value={form.sellerId} onChange={(event) => setForm((current) => ({ ...current, sellerId: event.target.value }))}><option value="">Nessuno</option>{data.sellers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Fornitore<select data-invoice-entry ref={supplierInputRef} value={form.supplierId} onChange={(event) => selectInvoiceSupplier(event.target.value)}><option value="">Nessuno</option>{data.suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}{item.cashUnregisteredByDefault ? ' · cash senza fattura' : item.paidOnDeliveryByDefault ? ' · pagato alla consegna' : ''}</option>)}</select></label>
          <label>Numero fattura<input data-invoice-entry placeholder="Facoltativo" value={form.number} onChange={(event) => setForm((current) => ({ ...current, number: event.target.value }))} /></label>
          <label>Descrizione<input data-invoice-entry value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} /></label>
          <label>Categoria<select data-invoice-entry value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}>{expenseCategories.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Imponibile<input data-invoice-entry ref={taxableAmountInputRef} inputMode="decimal" min="0" required value={form.taxableAmount} onChange={(event) => setForm((current) => ({ ...current, taxableAmount: event.target.value }))} /></label>
          <label>IVA facoltativa<input data-invoice-entry inputMode="decimal" min="0" placeholder="0,00" value={form.vat} onChange={(event) => setForm((current) => ({ ...current, vat: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Tab' && !event.shiftKey && lines.length === 0) { event.preventDefault(); theoreticalRevenueInputRef.current?.focus() } }} /></label>
          <label>Totale automatico<input readOnly tabIndex={-1} value={money(invoiceTotal)} /></label>
          <label>Venit totale<input data-invoice-entry ref={theoreticalRevenueInputRef} disabled={lines.length > 0} inputMode="decimal" value={lines.length > 0 ? String(lineRevenue) : form.theoreticalRevenue} onChange={(event) => setForm((current) => ({ ...current, theoreticalRevenue: event.target.value }))} /></label>
          <label>Merce acquistata senza fattura<input data-invoice-entry inputMode="decimal" min="0" placeholder="0,00" readOnly={unregisteredPurchase} value={unregisteredPurchase ? String(invoiceTotal) : form.unregisteredGoods} onChange={(event) => setForm((current) => ({ ...current, unregisteredGoods: event.target.value }))} /></label>
          <label>Ricarico fattura<input readOnly tabIndex={-1} value={`${invoiceMarkup}%`} /></label>
          <label className="checkbox-row accounting-paid-field"><input type="checkbox" checked={unregisteredPurchase || form.settled} disabled={unregisteredPurchase} onChange={(event) => setForm((current) => ({ ...current, settled: event.target.checked }))} /> Già pagata</label>
          <label className="checkbox-row accounting-paid-field"><input type="checkbox" checked={unregisteredPurchase} disabled={automaticCashPurchase} onChange={(event) => setForm((current) => ({ ...current, unregisteredPurchase: event.target.checked, settled: event.target.checked || current.settled }))} /> Nero</label>
        </div>
        {!archiveOnly && (
          <section className="invoice-verification-box">
          <div className="panel-heading">
            <div>
              <strong>Allegati e verifica contabile</strong>
              <small>
                Foto, PDF e documenti restano nel JSON separato dell’azienda:
                Google Drive in modalità Cloud, archivio locale in modalità
                Locale.
              </small>
            </div>
            <label className="checkbox-row">
              <input
                checked={verificationIncluded}
                disabled={!verificationAvailable}
                onChange={(event) => {
                  const checked = event.target.checked
                  setVerificationIncluded(checked)
                  if (checked && verificationImages.length > 0) {
                    void analyzeVerificationPhotos()
                  }
                }}
                type="checkbox"
              />
              Analizza per verifica contabile
            </label>
          </div>
          {!verificationSettings?.enabled ? (
            <small>
              Gli allegati possono essere archiviati; attiva Verifica contabile
              nelle Impostazioni per analizzare le foto.
            </small>
          ) : !verificationAvailable ? (
            <small>
              Gli allegati possono essere archiviati; seleziona un venditore
              confermato per abilitare l’analisi delle foto.
            </small>
          ) : null}
          <div className="invoice-verification-actions">
            <label className="button button-secondary">
              Carica foto o documenti
              <input
                accept={attachmentAccept}
                hidden
                multiple
                onChange={(event) => void uploadVerificationImages(event)}
                type="file"
              />
            </label>
            <button
              className="button button-secondary"
              disabled={
                !verificationAvailable ||
                verificationBusy ||
                !verificationImages.some(isImageAttachment)
              }
              onClick={() => void analyzeVerificationPhotos()}
              type="button"
            >
              {verificationBusy ? 'Analisi in corso...' : 'Analizza foto'}
            </button>
            {verificationOcrConfidence !== null && (
              <small>
                Qualità lettura OCR {verificationOcrConfidence.toFixed(0)}%
              </small>
            )}
          </div>
          {verificationImages.length > 0 && (
            <div className="review-photo-strip">
              {verificationImages.map((attachment, index) => (
                <AttachmentItem
                  attachment={attachment}
                  index={index}
                  key={`${attachment.slice(0, 40)}-${index}`}
                  onRemove={() =>
                    setVerificationImages((current) =>
                      current.filter(
                        (_, attachmentIndex) => attachmentIndex !== index,
                      ),
                    )
                  }
                />
              ))}
            </div>
          )}
          {verificationMessage && (
            <p className="import-message">{verificationMessage}</p>
          )}
          </section>
        )}
        {!archiveOnly && (
          <section className="invoice-lines-editor">
          <div className="panel-heading">
            <div>
              <strong>Righe prodotto</strong>
              <small>Costi e valori di vendita sono comprensivi di IVA.</small>
            </div>
          </div>
          <div className="invoice-line-form">
            <select
              aria-label="Prodotto della riga"
              onChange={(event) => selectProduct(event.target.value)}
              value={lineForm.productId}
            >
              <option value="">Prodotto libero</option>
              {data.products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                  {product.code ? ` · ${product.code}` : ''}
                </option>
              ))}
            </select>
            <input
              onChange={(event) =>
                setLineForm({
                  ...lineForm,
                  description: event.target.value,
                })
              }
              placeholder="Descrizione prodotto"
              value={lineForm.description}
            />
            <input
              aria-label="Quantità"
              inputMode="decimal"
              min="0"
              onChange={(event) =>
                setLineForm({ ...lineForm, quantity: event.target.value })
              }
              placeholder="Quantità"
              value={lineForm.quantity}
            />
            <input
              aria-label="Costo unitario IVA inclusa"
              inputMode="decimal"
              min="0"
              onChange={(event) =>
                setLineForm({
                  ...lineForm,
                  unitPurchaseCostInclVat: event.target.value,
                })
              }
              placeholder="Costo IVA inclusa"
              value={lineForm.unitPurchaseCostInclVat}
            />
            <input
              aria-label="Vendita unitaria IVA inclusa"
              inputMode="decimal"
              min="0"
              onChange={(event) =>
                setLineForm({
                  ...lineForm,
                  unitSalePriceInclVat: event.target.value,
                })
              }
              placeholder="Vendita / venit"
              value={lineForm.unitSalePriceInclVat}
            />
            <button
              className="button button-secondary"
              onClick={addInvoiceLine}
              type="button"
            >
              Aggiungi riga
            </button>
          </div>
          {lines.length > 0 && (
            <div className="data-table-wrap">
              <table className="data-table invoice-lines-table">
                <thead>
                  <tr>
                    <th>Prodotto</th>
                    <th>Qtà</th>
                    <th>Costo totale</th>
                    <th>Venit totale</th>
                    <th>Ricarico</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        {line.description}
                        <small>{line.productCode || 'Riga manuale'}</small>
                      </td>
                      <td>
                        {line.quantity} {line.unit}
                      </td>
                      <td>{money(line.purchaseTotalInclVat)}</td>
                      <td>{money(line.saleTotalInclVat)}</td>
                      <td>{line.markupPercent}%</td>
                      <td className="row-actions">
                        <RowDeleteButton
                          label="Rimuovi"
                          onConfirm={() =>
                            setLines((current) =>
                              current.filter((item) => item.id !== line.id),
                            )
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          </section>
        )}
        {editingId && (
          <div className="form-actions">
            <button className="button button-secondary" type="button" onClick={resetInvoiceForm}>Annulla</button>
          </div>
        )}
      </form>

      {!archiveOnly && (
      <form className="panel compact-form" onSubmit={distributeAdvance}>
        <div><strong>Anticipo fornitore a cascata</strong><small>Distribuisce il pagamento dalle fatture più vecchie.</small></div>
        <select required value={advanceSupplier} onChange={(event) => setAdvanceSupplier(event.target.value)}><option value="">Fornitore</option>{data.suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <input inputMode="decimal" placeholder="Importo" required value={advanceAmount} onChange={(event) => setAdvanceAmount(event.target.value)} />
        <button className="button button-secondary" type="submit">Distribuisci</button>
      </form>
      )}

      <section
        className={`panel${
          archiveOnly
            ? ' invoice-archive-panel'
            : ` accounting-records-panel${
                editingId ? ' accounting-records-panel-editing' : ''
              }`
        }`}
      >
        <div className="table-toolbar invoice-table-toolbar">
          <h2>Archivio fatture</h2>
          <div className="invoice-selection-summary" aria-live="polite">
            <div className="invoice-selection-total invoice-count-total">
              <small>Fatture registrate</small>
              <strong>{invoices.length}</strong>
              <span>Nel filtro corrente</span>
            </div>
            <div className="invoice-selection-total">
              <small>Totale fatture selezionate</small>
              <strong>{money(selectedInvoiceTotal)}</strong>
              <span>
                {selectedInvoices.length}{' '}
                {selectedInvoices.length === 1 ? 'fattura' : 'fatture'} ·{' '}
                {includePaidInInvoiceSelection
                  ? 'pagate e da pagare'
                  : 'solo da pagare'}
              </span>
            </div>
            <div className="invoice-selection-total invoice-selection-revenue">
              <small>Venit fatture selezionate</small>
              <strong>{money(selectedInvoiceRevenue)}</strong>
              <span>Stessa selezione</span>
            </div>
            <div className="invoice-selection-total invoice-supplier-debt">
              <small>
                {filteredSupplier
                  ? `Debito ${filteredSupplier.name}`
                  : 'Debito fornitori'}
              </small>
              <strong>{money(filteredSupplierDebt)}</strong>
              <span>Residuo nel filtro corrente</span>
            </div>
          </div>
          <div className="invoice-filters">
            <select
              aria-label="Filtra per stato"
              value={filter}
              onChange={(event) => {
                setInvoiceFilters((current) => ({
                  ...current,
                  status: event.target.value as typeof filter,
                }))
                resetInvoiceSelection()
              }}
            >
              <option value="all">Tutti gli stati</option>
              <option value="open">Da pagare</option>
              <option value="paid">Pagate</option>
            </select>
            <select
              aria-label="Filtra per fornitore"
              value={activeSupplierFilter}
              onChange={(event) => {
                setInvoiceFilters((current) => ({
                  ...current,
                  supplierId: event.target.value,
                }))
                resetInvoiceSelection()
              }}
            >
              <option value="">Tutti i fornitori</option>
              {data.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
            </select>
            <select
              aria-label="Filtra per venditore"
              value={activeSellerFilter}
              onChange={(event) => {
                setInvoiceFilters((current) => ({
                  ...current,
                  sellerId: event.target.value,
                }))
                resetInvoiceSelection()
              }}
            >
              <option value="">Tutti i venditori</option>
              {data.sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.name}</option>)}
            </select>
            <input
              aria-label="Filtra per mese fattura"
              type="month"
              value={monthFilter}
              onChange={(event) => {
                setInvoiceFilters((current) => ({
                  ...current,
                  month: event.target.value,
                }))
                resetInvoiceSelection()
              }}
            />
            <button
              className="button button-secondary"
              onClick={() => {
                setInvoiceFilters(invoiceFilterDefaults)
                resetInvoiceSelection()
              }}
              type="button"
            >
              Azzera filtri
            </button>
            <button className="button button-secondary" disabled={invoices.length === 0} onClick={() => void exportInvoicesExcel()} type="button">Esporta Excel</button>
            <button className="button button-secondary" disabled={efacturaInvoices.length === 0} onClick={openEfacturaExport} title="Esporta per il commercialista nel formato eFactura" type="button">Scarica CSV</button>
          </div>
        </div>
        <div className={`data-table-wrap${archiveOnly ? ' invoice-archive-table-wrap' : ' accounting-records-table-wrap'}`}>
          <table className="data-table">
            <thead><tr><th className="invoice-selection-column"><div className="invoice-selection-control"><input
              aria-label={
                includePaidInInvoiceSelection
                  ? 'Seleziona tutte le fatture visualizzate'
                  : 'Seleziona tutte le fatture non pagate visualizzate'
              }
              checked={allVisibleInvoicesSelected}
              disabled={selectableInvoiceIds.length === 0}
              onChange={toggleAllVisibleInvoices}
              type="checkbox"
            /><button
              aria-label={
                includePaidInInvoiceSelection
                  ? 'Disattiva la selezione delle fatture pagate'
                  : 'Includi anche le fatture pagate nella selezione'
              }
              aria-pressed={includePaidInInvoiceSelection}
              className={`toggle invoice-selection-mode-toggle${includePaidInInvoiceSelection ? ' on' : ''}`}
              onClick={togglePaidInvoiceSelectionMode}
              title={
                includePaidInInvoiceSelection
                  ? 'ON: somma fatture pagate e da pagare'
                  : 'OFF: somma solo fatture da pagare'
              }
              type="button"
            ><span /></button><strong>{includePaidInInvoiceSelection ? 'ON' : 'OFF'}</strong></div></th><th className="invoice-paid-column">Pagata</th><th>Data / N.</th><th>Fornitore / venditore</th><th>Totale</th><th>Venit / ricarico</th><th>Merce senza fattura</th><th>Stato / scadenza</th><th>Azioni</th></tr></thead>
            <tbody>
              {invoices.map((invoice) => {
                const dueState = invoiceDueState(invoice)
                return (
                <tr className={`invoice-row ${dueState}`} key={invoice.id}>
                  <td className="invoice-selection-column"><input
                    aria-label={`Seleziona fattura ${invoice.number || invoice.date}`}
                    checked={selectedInvoiceIds.includes(invoice.id)}
                    disabled={!includePaidInInvoiceSelection && invoice.settled}
                    onChange={() => toggleInvoiceSelection(invoice.id)}
                    type="checkbox"
                  /></td>
                  <td className="invoice-paid-column"><input
                    aria-label={`Segna fattura ${invoice.number || invoice.date} come pagata`}
                    checked={invoice.settled}
                    className="invoice-paid-checkbox"
                    disabled={invoice.unregisteredPurchase}
                    onChange={() => toggleInvoicePaid(invoice.id)}
                    type="checkbox"
                  /></td>
                  <td><strong>{invoice.date}</strong><small>{invoice.number || '—'} · {invoice.category}{invoice.unregisteredPurchase ? ' · NERO' : ''}</small></td>
                  <td>
                    {invoice.supplierName || '—'}
                    <small>
                      <span className={`seller-name ${sellerColorClass(invoice.sellerName)}`}>
                        {invoice.sellerName || 'Venditore non indicato'}
                      </span>
                      {' · '}{invoice.description}
                    </small>
                  </td>
                  <td>{money(invoice.total)}<small>Residuo {money(invoiceRemaining(invoice))}</small></td>
                  <td>{money(invoice.theoreticalRevenue)}<small>Ricarico {invoice.markupPercent}% · {invoice.lines.length} righe{invoice.verificationIncluded ? ' · Verifica attiva' : ''}{invoice.verificationImages.length > 0 ? ` · ${invoice.verificationImages.length} allegati` : ''}</small></td>
                  <td>{money(invoice.unregisteredGoods)}</td>
                  <td>
                    <span className={`record-status ${dueState}`}>
                      {dueState === 'paid'
                        ? 'Pagata'
                        : dueState === 'overdue'
                          ? 'Scaduta'
                          : dueState === 'due-soon'
                            ? 'In scadenza'
                            : invoice.paidAmount > 0
                              ? 'Parziale'
                              : 'Da pagare'}
                    </span>
                    <small>Scadenza {invoice.dueDate || 'non indicata'}</small>
                  </td>
                  <td className="row-actions">
                    <button type="button" onClick={() => edit(invoice)}>Modifica</button>
                    {invoice.verificationImages.length > 0 && (
                      <button
                        onClick={() => setAttachmentInvoiceId(invoice.id)}
                        type="button"
                      >
                        Visualizza allegati
                      </button>
                    )}
                    {!invoice.settled && <button type="button" onClick={() => { setPaymentTarget(invoice); setPaymentAmount('') }}>Acconto / paga</button>}
                    <RowDeleteButton onConfirm={() => remove(invoice.id)} />
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
          {invoices.length === 0 && <div className="empty-state compact-empty"><strong>Nessuna fattura</strong><span>{archiveOnly ? 'Modifica i filtri per cercare nell’archivio.' : "Usa il modulo sopra per l'inserimento manuale."}</span></div>}
        </div>
      </section>

      {attachmentInvoice && (
        <div
          className="attachment-preview-overlay"
          onClick={() => setAttachmentInvoiceId(null)}
          role="presentation"
        >
          <div
            aria-label={`Allegati fattura ${attachmentInvoice.number || attachmentInvoice.date}`}
            aria-modal="true"
            className="attachment-preview"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div>
              <strong>
                Allegati fattura{' '}
                {attachmentInvoice.number || attachmentInvoice.date}
              </strong>
              <small>
                {attachmentInvoice.supplierName ||
                  'Fornitore non indicato'}
              </small>
            </div>
            <AttachmentGallery images={attachmentInvoice.verificationImages} />
            <button
              className="button button-secondary"
              onClick={() => setAttachmentInvoiceId(null)}
              type="button"
            >
              Chiudi
            </button>
          </div>
        </div>
      )}

      {efacturaSupplierKeys && (
        <div
          className="attachment-preview-overlay"
          onClick={() => setEfacturaSupplierKeys(null)}
          role="presentation"
        >
          <div
            aria-label="Scarica CSV per il commercialista"
            aria-modal="true"
            className="attachment-preview efactura-export"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div>
              <strong>Scarica CSV per il commercialista</strong>
              <small>
                {monthFilter ? `Mese ${monthFilter}` : 'Tutti i mesi'} ·
                formato eFactura · seleziona i fornitori da inserire
              </small>
            </div>
            {efacturaGroups.length === 0 ? (
              <p>Nessuna fattura con imponibile o IVA da esportare.</p>
            ) : (
              <>
                <div className="efactura-export-actions">
                  <button
                    className="button button-secondary"
                    onClick={() =>
                      setEfacturaSupplierKeys(
                        efacturaGroups.map((group) => group.key),
                      )
                    }
                    type="button"
                  >
                    Seleziona tutti
                  </button>
                  <button
                    className="button button-secondary"
                    onClick={() => setEfacturaSupplierKeys([])}
                    type="button"
                  >
                    Deseleziona tutti
                  </button>
                </div>
                <div className="efactura-export-list">
                  {efacturaGroups.map((group) => (
                    <label key={group.key}>
                      <input
                        checked={efacturaSupplierKeys.includes(group.key)}
                        onChange={() => toggleEfacturaSupplier(group.key)}
                        type="checkbox"
                      />
                      <span>
                        <strong>{group.name || 'Fornitore non indicato'}</strong>
                        <small>
                          IDNO {group.idno}
                          {group.idno === missingIdno ? ' (mancante)' : ''} ·{' '}
                          {group.invoiceCount} fatture · {money(group.total)}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
            <div className="efactura-export-actions">
              <button
                className="button button-primary"
                disabled={efacturaSupplierKeys.length === 0}
                onClick={() => void downloadEfacturaCsv()}
                type="button"
              >
                Scarica
              </button>
              <button
                className="button button-secondary"
                onClick={() => setEfacturaSupplierKeys(null)}
                type="button"
              >
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}

      {currentPaymentTarget && (
        <form className="panel payment-panel" onSubmit={addPayment}>
          <div><strong>Pagamento parziale o saldo fattura {currentPaymentTarget.number}</strong><small>Inserisci un acconto oppure l'intero residuo di {money(invoiceRemaining(currentPaymentTarget))}</small></div>
          <input inputMode="decimal" max={invoiceRemaining(currentPaymentTarget)} placeholder="Importo pagato" required value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} />
          <input type="date" required value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} />
          <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)}>{paymentMethods.map((item) => <option key={item}>{item}</option>)}</select>
          <button className="button button-primary" type="submit">Registra pagamento</button>
          <button className="button button-secondary" type="button" onClick={() => setPaymentTarget(null)}>Chiudi</button>
          {currentPaymentTarget.payments.length > 0 && (
            <div className="invoice-payment-history">
              <strong>Acconti e pagamenti registrati</strong>
              {currentPaymentTarget.payments.map((payment) => (
                <div className="invoice-payment-history-row" key={payment.id}>
                  <span>
                    {payment.date} · {money(payment.amount)} · {payment.method}
                  </span>
                  <RowDeleteButton
                    label="Cancella acconto"
                    onConfirm={() =>
                      removePayment(currentPaymentTarget.id, payment.id)
                    }
                  />
                </div>
              ))}
            </div>
          )}
          {currentPaymentTarget.paidAmount > 0 &&
            currentPaymentTarget.payments.length === 0 && (
              <div className="invoice-payment-history">
                <strong>Pagamento parziale senza dettaglio</strong>
                <div className="invoice-payment-history-row">
                  <span>{money(currentPaymentTarget.paidAmount)}</span>
                  <RowDeleteButton
                    label="Azzera parziale"
                    onConfirm={() =>
                      clearRecordedPayment(currentPaymentTarget.id)
                    }
                  />
                </div>
              </div>
            )}
        </form>
      )}
    </>
  )
}

const emptyTaking = {
  date: today(),
  sellerId: '',
  cash: '',
  pos: '',
  vat: '',
  realTotal: '',
  withdrawal: '',
  unregisteredGoods: '',
}

interface TakingsPanelProps {
  compact?: boolean
}

export function TakingsPanel({ compact = false }: TakingsPanelProps) {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const takingFilterDefaults = { sellerId: '', month: '' }
  const [takingFilters, setTakingFilters] = useStoredFilters(
    `accounting-taking-filters:${data.company?.id ?? 'none'}`,
    takingFilterDefaults,
  )
  const [form, setForm] = useState({ ...emptyTaking })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [repeatDate, setRepeatDate] = useState(false)
  const [repeatSeller, setRepeatSeller] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const sellerFilter = takingFilters.sellerId
  const monthFilter = takingFilters.month
  const takingFormRef = useRef<HTMLFormElement>(null)
  const dateInputRef = useRef<HTMLInputElement>(null)
  const sellerInputRef = useRef<HTMLSelectElement>(null)
  const cashInputRef = useRef<HTMLInputElement>(null)
  const official = data.takings.reduce(
    (sum, item) => sum + item.cash + item.pos,
    0,
  )
  const real = data.takings.reduce(
    (sum, item) => sum + realTaking(item),
    0,
  )
  const activeSellerFilter = data.sellers.some(
    (seller) => seller.id === sellerFilter,
  )
    ? sellerFilter
    : ''
  const cashBalances = cashBalanceByTaking(data.takings)
  const takings = data.takings
    .filter(
      (taking) =>
        !activeSellerFilter || taking.sellerId === activeSellerFilter,
    )
    .filter(
      (taking) => !monthFilter || taking.date.slice(0, 7) === monthFilter,
    )
    .sort((left, right) => right.date.localeCompare(left.date))
  const sellerTakingSummaries = data.sellers.map((seller) => ({
    seller,
    real: roundMoney(
      data.takings
        .filter((taking) => taking.sellerId === seller.id)
        .filter(
          (taking) =>
            !monthFilter || taking.date.slice(0, 7) === monthFilter,
        )
        .reduce((sum, taking) => sum + realTaking(taking), 0),
    ),
  }))
  const visibleSellerTakingSummaries = sellerTakingSummaries.filter(
    ({ real: sellerReal }) => sellerReal > 0.005,
  )
  const workedDays = [
    ...new Set(
      takings
        .map((taking) => taking.date)
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date ?? '')),
    ),
  ].sort()
  const takingSummaryPeriod = monthFilter
    ? new Intl.DateTimeFormat('it-IT', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${monthFilter}-01T00:00:00Z`))
    : 'Tutto lo storico'

  function pendingUnregisteredGoods(
    date: string,
    sellerId: string,
    excludedTakingId: string | null,
  ) {
    if (!date || !sellerId) return 0
    const invoiced = data.invoices
      .filter(
        (invoice) =>
          invoice.date === date && invoice.sellerId === sellerId,
      )
      .reduce((sum, invoice) => sum + invoice.unregisteredGoods, 0)
    const alreadyRecorded = data.takings
      .filter(
        (taking) =>
          taking.id !== excludedTakingId &&
          taking.date === date &&
          taking.sellerId === sellerId,
      )
      .reduce((sum, taking) => sum + taking.unregisteredGoods, 0)
    return roundMoney(Math.max(0, invoiced - alreadyRecorded))
  }

  function updateTakingDate(date: string) {
    setForm((current) => ({
      ...current,
      date,
      unregisteredGoods: String(
        pendingUnregisteredGoods(date, current.sellerId, editingId),
      ),
    }))
  }

  function updateTakingSeller(sellerId: string) {
    setForm((current) => ({
      ...current,
      sellerId,
      unregisteredGoods: String(
        pendingUnregisteredGoods(current.date, sellerId, editingId),
      ),
    }))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const realTotal = amountExpression(form.realTotal)
    if (realTotal === null) {
      setFormError(
        'Incasso reale non valido: usa numeri e i simboli +, -, ×, ÷ o parentesi.',
      )
      return
    }
    const unregisteredGoods = amountExpression(form.unregisteredGoods)
    if (unregisteredGoods === null) {
      setFormError(
        'Merce acquistata senza fattura non valida: usa numeri e i simboli +, -, ×, ÷ o parentesi.',
      )
      return
    }
    const cash = numberValue(form.cash)
    const pos = numberValue(form.pos)
    const vat = numberValue(form.vat)
    if (vat > cash + pos) {
      setFormError("L'IVA inclusa non può superare Cash + POS.")
      return
    }
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        const seller = data.sellers.find((item) => item.id === form.sellerId)
        const taking: AccountingTaking = {
          id: editingId ?? createId('taking'),
          companyId,
          date: form.date,
          sellerId: seller?.id ?? null,
          sellerName: seller?.name ?? '',
          cash,
          pos,
          vat,
          realTotal,
          realTotalExpression: form.realTotal,
          withdrawal: numberValue(form.withdrawal),
          unregisteredGoods,
          unregisteredGoodsExpression: form.unregisteredGoods,
        }
        return {
          ...current,
          takings: editingId
            ? current.takings.map((item) =>
                item.id === editingId ? taking : item,
              )
            : [taking, ...current.takings],
        }
      }),
    )
    const wasEditing = editingId !== null
    setEditingId(null)
    setForm(
      wasEditing
        ? { ...emptyTaking, date: today() }
        : {
            ...emptyTaking,
            date: repeatDate ? form.date : today(),
            sellerId: repeatSeller ? form.sellerId : '',
          },
    )
    setFormError(null)
    if (!wasEditing) {
      window.requestAnimationFrame(() => {
        const nextInput = !repeatDate
          ? dateInputRef.current
          : !repeatSeller
            ? sellerInputRef.current
            : cashInputRef.current
        nextInput?.focus()
      })
    }
  }

  function handleTakingEnter(event: KeyboardEvent<HTMLFormElement>) {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return
    }
    const target = event.target
    if (
      !(target instanceof HTMLInputElement) &&
      !(target instanceof HTMLSelectElement)
    ) {
      return
    }
    if (!target.matches('[data-taking-entry]')) return

    event.preventDefault()
    const takingForm = takingFormRef.current
    if (!takingForm) return
    const fields = Array.from(
      takingForm.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        '[data-taking-entry]',
      ),
    ).filter((field) => !field.disabled)
    const nextField = fields[fields.indexOf(target) + 1]
    if (nextField) {
      nextField.focus()
      return
    }
    takingForm.requestSubmit()
  }

  function editTaking(taking: AccountingTaking) {
    setEditingId(taking.id)
    setForm({
      date: taking.date,
      sellerId: taking.sellerId ?? '',
      cash: String(taking.cash),
      pos: String(taking.pos),
      vat: String(taking.vat),
      realTotal: taking.realTotalExpression ?? String(taking.realTotal),
      withdrawal: String(taking.withdrawal),
      unregisteredGoods:
        taking.unregisteredGoodsExpression ?? String(taking.unregisteredGoods),
    })
    setFormError(null)
    window.requestAnimationFrame(() => {
      takingFormRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      })
      dateInputRef.current?.focus({ preventScroll: true })
    })
  }

  async function exportTakingsExcel() {
    const XLSX = await import('xlsx')
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(
        takings.map((taking) => ({
          Data: taking.date,
          Venditore: taking.sellerName,
          Cash: taking.cash,
          POS: taking.pos,
          'IVA inclusa': taking.vat,
          'Incasso reale': taking.realTotal,
          'Cash ritirato': taking.withdrawal,
          'Merce acquistata senza fattura': taking.unregisteredGoods,
          'Cash in mano': cashBalances.get(taking.id) ?? 0,
        })),
      ),
      'Incassi',
    )
    XLSX.writeFile(
      workbook,
      `incassi-${filenamePart(data.company?.name ?? '')}-${new Date().toISOString().slice(0, 10)}.xlsx`,
    )
  }

  return (
    <>
      <section className="stats-strip">
        <div><span>Ufficiale</span><strong>{money(official)}</strong></div>
        <div><span>Reale</span><strong>{money(real)}</strong></div>
        <div><span>Ritiri cash</span><strong>{money(data.takings.reduce((sum, item) => sum + item.withdrawal, 0))}</strong></div>
        <div><span>Merce senza fattura</span><strong>{money(data.takings.reduce((sum, item) => sum + item.unregisteredGoods, 0))}</strong></div>
      </section>
      <form
        className={`panel accounting-form${compact ? ' takings-entry-compact' : ''}`}
        onKeyDown={handleTakingEnter}
        onSubmit={submit}
        ref={takingFormRef}
      >
        <div className="panel-heading invoice-form-heading">
          <div>
            <span className="eyebrow">INSERIMENTO MANUALE</span>
            <h2>{editingId ? 'Modifica incasso' : 'Nuovo incasso'}</h2>
          </div>
          {!editingId && (
            <div className="invoice-entry-options">
              <label className="checkbox-row">
                <input
                  checked={repeatDate}
                  onChange={(event) => {
                    setRepeatDate(event.target.checked)
                    if (event.target.checked) setRepeatSeller(true)
                  }}
                  type="checkbox"
                />
                Mantieni ultima data
              </label>
              <label className="checkbox-row">
                <input
                  checked={repeatSeller}
                  onChange={(event) => setRepeatSeller(event.target.checked)}
                  type="checkbox"
                />
                Mantieni venditore
              </label>
            </div>
          )}
        </div>
        <div className="form-grid accounting-fields">
          <label>Data<input data-taking-entry ref={dateInputRef} type="date" required value={form.date} onChange={(event) => updateTakingDate(event.target.value)} /></label>
          <label>Venditore<select data-taking-entry ref={sellerInputRef} value={form.sellerId} onChange={(event) => updateTakingSeller(event.target.value)}><option value="">Nessuno</option>{data.sellers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Cash<input data-taking-entry ref={cashInputRef} inputMode="decimal" value={form.cash} onChange={(event) => setForm({ ...form, cash: event.target.value })} /></label>
          <label>POS<input data-taking-entry inputMode="decimal" value={form.pos} onChange={(event) => setForm({ ...form, pos: event.target.value })} /></label>
          <label>IVA inclusa in Cash + POS<input data-taking-entry inputMode="decimal" value={form.vat} onChange={(event) => setForm({ ...form, vat: event.target.value })} /></label>
          <label>Incasso reale totale<input data-taking-entry inputMode="text" placeholder="Es. =1000+2000" value={form.realTotal} onChange={(event) => setForm({ ...form, realTotal: event.target.value })} /></label>
          <label>Cash ritirato<input data-taking-entry inputMode="decimal" value={form.withdrawal} onChange={(event) => setForm({ ...form, withdrawal: event.target.value })} /></label>
          <label>Merce aq. senza fattura<input data-taking-entry inputMode="text" placeholder="Es. =1000+200-50" value={form.unregisteredGoods} onChange={(event) => setForm({ ...form, unregisteredGoods: event.target.value })} /></label>
        </div>
        {formError && <p className="import-message">{formError}</p>}
        <div className="form-actions">
          {editingId && <button className="button button-secondary" type="button" onClick={() => { setEditingId(null); setForm({ ...emptyTaking }); setFormError(null) }}>Annulla</button>}
          <button className="button button-primary" type="submit">{editingId ? 'Salva modifiche' : 'Registra incasso'}</button>
        </div>
      </form>
      <section className="panel taking-seller-summary">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">INCASSO REALE PER VENDITORE</span>
            <h2>{takingSummaryPeriod}</h2>
            <p>
              Le card seguono il filtro mese. Premi una card per filtrare
              anche l’elenco.
            </p>
          </div>
        </div>
        <div className="taking-seller-card-grid">
          {visibleSellerTakingSummaries.length === 0 && (
            <p>Nessun incasso reale nel periodo.</p>
          )}
          {visibleSellerTakingSummaries.map(({ seller, real: sellerReal }) => (
            <button
              className={`taking-seller-card ${
                activeSellerFilter === seller.id ? 'active' : ''
              }`}
              key={seller.id}
              onClick={() =>
                setTakingFilters((current) => ({
                  ...current,
                  sellerId:
                    current.sellerId === seller.id ? '' : seller.id,
                }))
              }
              type="button"
            >
              <span
                className={`seller-name ${sellerColorClass(seller.name)}`}
              >
                {seller.name}
              </span>
              <strong>{money(sellerReal)}</strong>
              <small>Incasso reale</small>
            </button>
          ))}
        </div>
      </section>
      {(monthFilter || activeSellerFilter) && (
        <section className="panel taking-worked-days">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">GIORNI LAVORATI</span>
              <h2>
                {workedDays.length}{' '}
                {workedDays.length === 1 ? 'giorno' : 'giorni'}
              </h2>
              <p>
                {activeSellerFilter
                  ? data.sellers.find((seller) => seller.id === activeSellerFilter)?.name
                  : 'Tutti i venditori'}{' '}
                · {takingSummaryPeriod}
              </p>
            </div>
          </div>
          <div className="taking-worked-days-list">
            {workedDays.map((day) => (
              <span key={day}>
                {new Intl.DateTimeFormat('it-IT', {
                  weekday: 'short',
                  day: '2-digit',
                  month: '2-digit',
                  timeZone: 'UTC',
                }).format(new Date(`${day}T00:00:00Z`))}
              </span>
            ))}
          </div>
        </section>
      )}
      <section className="panel accounting-records-panel">
        <div className="table-toolbar invoice-table-toolbar">
          <h2>Storico incassi</h2>
          <div className="invoice-filters">
            <select aria-label="Filtra incassi per venditore" value={activeSellerFilter} onChange={(event) => setTakingFilters((current) => ({ ...current, sellerId: event.target.value }))}>
              <option value="">Tutti i venditori</option>
              {data.sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.name}</option>)}
            </select>
            <input aria-label="Filtra incassi per mese" type="month" value={monthFilter} onChange={(event) => setTakingFilters((current) => ({ ...current, month: event.target.value }))} />
            <button className="button button-secondary" onClick={() => setTakingFilters(takingFilterDefaults)} type="button">Azzera filtri</button>
            <button className="button button-secondary" disabled={takings.length === 0} onClick={() => void exportTakingsExcel()} type="button">Esporta Excel</button>
          </div>
        </div>
        <div className="data-table-wrap accounting-records-table-wrap">
          <table className="data-table"><thead><tr><th>Data</th><th>Venditore</th><th>Cash</th><th>POS</th><th>IVA inclusa</th><th>Reale</th><th>Cash ritirato</th><th>Merce aq. senza fattura</th><th>Cash in mano</th><th>Azioni</th></tr></thead>
            <tbody>{takings.map((taking) => (
              <tr key={taking.id}><td>{taking.date}</td><td>{taking.sellerName || '—'}</td><td>{money(taking.cash)}</td><td>{money(taking.pos)}</td><td>{money(taking.vat)}</td><td>{money(realTaking(taking))}</td><td>{money(taking.withdrawal)}</td><td>{money(taking.unregisteredGoods)}</td><td><strong>{money(cashBalances.get(taking.id) ?? 0)}</strong></td><td className="row-actions"><button type="button" onClick={() => editTaking(taking)}>Modifica</button><RowDeleteButton onConfirm={() => updateAccounting((current) => ({ ...current, takings: current.takings.filter((item) => item.id !== taking.id) }))} /></td></tr>
            ))}</tbody>
          </table>
          {takings.length === 0 && <div className="empty-state compact-empty"><strong>Nessun incasso</strong><span>Modifica i filtri oppure registra un nuovo incasso.</span></div>}
        </div>
      </section>
    </>
  )
}

function ContactsPanel() {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const [editingSellerId, setEditingSellerId] = useState<string | null>(null)
  const [sellerName, setSellerName] = useState('')
  const [sellerPhone, setSellerPhone] = useState('')
  const [sellerPointOfSale, setSellerPointOfSale] = useState(false)
  const [sellerProductionCostDistributor, setSellerProductionCostDistributor] =
    useState(false)
  const [sellerProductionCostRecipient, setSellerProductionCostRecipient] =
    useState(false)
  const [sellerAutoSelect, setSellerAutoSelect] = useState(false)
  const [sellerOverviewPriority, setSellerOverviewPriority] = useState('')
  const [sellerDeleteError, setSellerDeleteError] = useState<string | null>(
    null,
  )
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(
    null,
  )
  const [supplierName, setSupplierName] = useState('')
  const [supplierTaxId, setSupplierTaxId] = useState('')
  const [supplierLinkedSellerId, setSupplierLinkedSellerId] = useState('')
  const [
    supplierRevenueTransferEnabled,
    setSupplierRevenueTransferEnabled,
  ] = useState(false)
  const [supplierCashUnregistered, setSupplierCashUnregistered] =
    useState(false)
  const [supplierPaidOnDelivery, setSupplierPaidOnDelivery] = useState(false)
  const [supplierPaymentTerms, setSupplierPaymentTerms] = useState(
    String(defaultPaymentTermsDays),
  )

  function addSeller(event: FormEvent) {
    event.preventDefault()
    setSellerDeleteError(null)
    const name = sellerName.trim()
    const phone = sellerPhone.trim()
    const overviewPriority = Math.max(
      0,
      Math.round(numberValue(sellerOverviewPriority)),
    )
    const sellerId = editingSellerId ?? createId('accounting-seller')
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        const sellers = sellerAutoSelect
          ? current.sellers.map((seller) => ({
              ...seller,
              autoSelect: false,
            }))
          : current.sellers
        return {
          ...current,
          sellers: editingSellerId
            ? sellers.map((seller) =>
                seller.id === editingSellerId
                  ? {
                      ...seller,
                      name,
                      phone,
                      pointOfSaleSeller: sellerPointOfSale,
                      productionCostDistributor:
                        sellerProductionCostDistributor,
                      productionCostRecipient: sellerProductionCostRecipient,
                      autoSelect: sellerAutoSelect,
                      overviewPriority,
                    }
                  : seller,
              )
            : [
                {
                  id: sellerId,
                  companyId,
                  name,
                  email: '',
                  phone,
                  city: '',
                  notes: '',
                  pointOfSaleSeller: sellerPointOfSale,
                  productionCostDistributor:
                    sellerProductionCostDistributor,
                  productionCostRecipient: sellerProductionCostRecipient,
                  autoSelect: sellerAutoSelect,
                  overviewPriority,
                },
                ...sellers,
              ],
          invoices: editingSellerId
            ? current.invoices.map((invoice) =>
                invoice.sellerId === editingSellerId
                  ? { ...invoice, sellerName: name }
                  : invoice,
              )
            : current.invoices,
          takings: editingSellerId
            ? current.takings.map((taking) =>
                taking.sellerId === editingSellerId
                  ? { ...taking, sellerName: name }
                  : taking,
              )
            : current.takings,
          suppliers: sellerProductionCostDistributor
            ? current.suppliers.map((supplier) => {
                const normalizedSupplierName = supplier.name
                  .trim()
                  .toLocaleLowerCase()
                const normalizedOldName = current.sellers
                  .find((seller) => seller.id === editingSellerId)
                  ?.name.trim()
                  .toLocaleLowerCase()
                return (
                  supplier.linkedSellerId === sellerId ||
                  normalizedSupplierName === name.toLocaleLowerCase() ||
                  (normalizedOldName &&
                    normalizedSupplierName === normalizedOldName)
                )
                  ? { ...supplier, linkedSellerId: sellerId }
                  : supplier
              })
            : current.suppliers,
          expenses: editingSellerId
            ? current.expenses.map((expense) =>
                expense.sellerId === editingSellerId
                  ? { ...expense, sellerName: name }
                  : expense,
              )
            : current.expenses,
        }
      }),
    )
    setEditingSellerId(null)
    setSellerName('')
    setSellerPhone('')
    setSellerPointOfSale(false)
    setSellerProductionCostDistributor(false)
    setSellerProductionCostRecipient(false)
    setSellerAutoSelect(false)
    setSellerOverviewPriority('')
  }

  function editSeller(seller: AccountingSeller) {
    setSellerDeleteError(null)
    setEditingSellerId(seller.id)
    setSellerName(seller.name)
    setSellerPhone(seller.phone)
    setSellerPointOfSale(seller.pointOfSaleSeller)
    setSellerProductionCostDistributor(seller.productionCostDistributor)
    setSellerProductionCostRecipient(seller.productionCostRecipient)
    setSellerAutoSelect(seller.autoSelect)
    setSellerOverviewPriority(
      seller.overviewPriority > 0 ? String(seller.overviewPriority) : '',
    )
  }

  function cancelSellerEdit() {
    setEditingSellerId(null)
    setSellerName('')
    setSellerPhone('')
    setSellerPointOfSale(false)
    setSellerProductionCostDistributor(false)
    setSellerProductionCostRecipient(false)
    setSellerAutoSelect(false)
    setSellerOverviewPriority('')
  }

  function deleteSeller(seller: AccountingSeller) {
    const linkedProducts = data.productionSettings.filter(
      (settings) =>
        settings.workerIds.includes(seller.id) ||
        settings.sellerIds.includes(seller.id),
    ).length
    const linkedRates = data.productionWorkerRates.filter(
      (rate) => rate.sellerId === seller.id,
    ).length
    const linkedWorkEntries = data.productionWorkEntries.filter(
      (entry) => entry.sellerId === seller.id,
    ).length
    if (linkedProducts || linkedRates || linkedWorkEntries) {
      setSellerDeleteError(
        `${seller.name} non è stata eliminata: è collegata a ${linkedProducts} prodotti, ${linkedRates} tariffe e ${linkedWorkEntries} registrazioni di lavoro. Riassegna prima questi dati in Costo prodotto e Stipendi produzione.`,
      )
      return
    }
    setSellerDeleteError(null)
    updateAccounting((current) => ({
      ...current,
      sellers: current.sellers.filter((item) => item.id !== seller.id),
      suppliers: current.suppliers.map((supplier) =>
        supplier.linkedSellerId === seller.id
          ? { ...supplier, linkedSellerId: null }
          : supplier,
      ),
    }))
  }

  function addSupplier(event: FormEvent) {
    event.preventDefault()
    const name = supplierName.trim()
    const taxId = supplierTaxId.trim()
    const linkedSellerId =
      supplierLinkedSellerId ||
      bestContactNameMatch(name, data.sellers)?.id ||
      null
    const paymentTermsDays = Math.max(
      0,
      Math.min(365, Math.round(numberValue(supplierPaymentTerms))),
    )
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => ({
        ...current,
        suppliers: editingSupplierId
          ? current.suppliers.map((supplier) =>
              supplier.id === editingSupplierId
                ? {
                    ...supplier,
                    name,
                    taxId,
                    linkedSellerId,
                    paymentTermsDays,
                    sellerRevenueTransferEnabled:
                      supplierRevenueTransferEnabled,
                    cashUnregisteredByDefault: supplierCashUnregistered,
                    paidOnDeliveryByDefault: supplierPaidOnDelivery,
                  }
                : supplier,
            )
          : [
              {
                id: createId('accounting-supplier'),
                companyId,
                name,
                taxId,
                linkedSellerId,
                email: '',
                phone: '',
                city: '',
                notes: '',
                paymentTermsDays,
                sellerRevenueTransferEnabled:
                  supplierRevenueTransferEnabled,
                cashUnregisteredByDefault: supplierCashUnregistered,
                paidOnDeliveryByDefault: supplierPaidOnDelivery,
              },
              ...current.suppliers,
            ],
        invoices: editingSupplierId
          ? current.invoices.map((invoice) =>
              invoice.supplierId === editingSupplierId
                ? { ...invoice, supplierName: name }
                : invoice,
            )
          : current.invoices,
        products: editingSupplierId
          ? current.products.map((product) =>
              product.supplierId === editingSupplierId
                ? { ...product, supplierName: name }
                : product,
            )
          : current.products,
      })),
    )
    setEditingSupplierId(null)
    setSupplierName('')
    setSupplierTaxId('')
    setSupplierLinkedSellerId('')
    setSupplierPaymentTerms(String(defaultPaymentTermsDays))
    setSupplierRevenueTransferEnabled(false)
    setSupplierCashUnregistered(false)
    setSupplierPaidOnDelivery(false)
  }

  function editSupplier(supplier: AccountingSupplier) {
    const matchingSeller = bestContactNameMatch(
      supplier.name,
      data.sellers,
    )
    setEditingSupplierId(supplier.id)
    setSupplierName(supplier.name)
    setSupplierTaxId(supplier.taxId)
    setSupplierLinkedSellerId(
      matchingSeller?.id ?? supplier.linkedSellerId ?? '',
    )
    setSupplierPaymentTerms(String(supplier.paymentTermsDays))
    setSupplierRevenueTransferEnabled(supplier.sellerRevenueTransferEnabled)
    setSupplierCashUnregistered(supplier.cashUnregisteredByDefault)
    setSupplierPaidOnDelivery(supplier.paidOnDeliveryByDefault)
  }

  function cancelSupplierEdit() {
    setEditingSupplierId(null)
    setSupplierName('')
    setSupplierTaxId('')
    setSupplierLinkedSellerId('')
    setSupplierPaymentTerms(String(defaultPaymentTermsDays))
    setSupplierRevenueTransferEnabled(false)
    setSupplierCashUnregistered(false)
    setSupplierPaidOnDelivery(false)
  }

  return (
    <section className="contact-columns">
      <article className="panel">
        <div className="panel-heading"><div><span className="eyebrow">ANAGRAFICA</span><h2>Venditori</h2></div><span className="count-pill">{data.sellers.length}</span></div>
        <form className="inline-create-form contact-form" onSubmit={addSeller}>
          <label className="contact-field">
            <span>Nome venditore</span>
            <input placeholder="Inserisci il nome" required value={sellerName} onChange={(event) => setSellerName(event.target.value)} />
          </label>
          <label className="contact-field">
            <span>Telefono</span>
            <input placeholder="Inserisci il telefono" value={sellerPhone} onChange={(event) => setSellerPhone(event.target.value)} />
          </label>
          <label className="contact-field">
            <span>Priorità panoramica</span>
            <input min="1" placeholder="Esempio: 1" type="number" value={sellerOverviewPriority} onChange={(event) => setSellerOverviewPriority(event.target.value)} />
          </label>
          <label className="contact-checkbox-field">
            <input checked={sellerPointOfSale} onChange={(event) => setSellerPointOfSale(event.target.checked)} type="checkbox" />
            Venditrice reale del punto vendita
          </label>
          <label className="contact-checkbox-field">
            <input
              checked={sellerProductionCostDistributor}
              onChange={(event) => {
                setSellerProductionCostDistributor(event.target.checked)
                if (event.target.checked) setSellerProductionCostRecipient(false)
              }}
              type="checkbox"
            />
            Distributore costi produzione
          </label>
          <label className="contact-checkbox-field">
            <input
              checked={sellerProductionCostRecipient}
              onChange={(event) => {
                setSellerProductionCostRecipient(event.target.checked)
                if (event.target.checked) setSellerProductionCostDistributor(false)
              }}
              type="checkbox"
            />
            Riceve quota fatture del distributore
          </label>
          <label className="contact-checkbox-field">
            <input checked={sellerAutoSelect} onChange={(event) => setSellerAutoSelect(event.target.checked)} type="checkbox" />
            Selezione automatica in fatture e incassi
          </label>
          <div className="contact-form-actions">
            <button className="button button-primary" type="submit">{editingSellerId ? 'Salva modifiche' : 'Aggiungi venditore'}</button>
            {editingSellerId ? <button type="button" onClick={cancelSellerEdit}>Annulla</button> : null}
          </div>
        </form>
        {sellerDeleteError && (
          <p className="form-error">{sellerDeleteError}</p>
        )}
        <div className="record-list">{data.sellers.map((seller) => {
          const takings = data.takings.filter((item) => item.sellerId === seller.id)
          const total = takings.reduce((sum, item) => sum + realTaking(item), 0)
          return <div className="record-card" key={seller.id}><span><strong>{seller.name}</strong><small>{seller.phone || 'Nessun telefono'} · {takings.length} incassi</small><small>{seller.pointOfSaleSeller ? 'Venditrice reale del punto vendita' : 'Personale produzione / altro'} · {seller.productionCostDistributor ? 'Distributore costi produzione' : seller.productionCostRecipient ? 'Riceve quota costi produzione' : 'Nessuna quota produzione'} · {seller.overviewPriority > 0 ? `Priorità panoramica: ${seller.overviewPriority}` : 'Nessuna priorità'}{seller.autoSelect ? ' · selezione automatica' : ''}</small></span><span><strong>{money(total)}</strong><button type="button" onClick={() => editSeller(seller)}>Modifica</button><RowDeleteButton onConfirm={() => deleteSeller(seller)} /></span></div>
        })}</div>
      </article>
      <article className="panel">
        <div className="panel-heading"><div><span className="eyebrow">ANAGRAFICA</span><h2>Fornitori</h2></div><span className="count-pill">{data.suppliers.length}</span></div>
        <form className="inline-create-form contact-form" onSubmit={addSupplier}>
          <label className="contact-field">
            <span>Nome fornitore</span>
            <input placeholder="Inserisci la ragione sociale" required value={supplierName} onChange={(event) => setSupplierName(event.target.value)} />
          </label>
          <label className="contact-field">
            <span>Partita IVA</span>
            <input placeholder="Inserisci la Partita IVA" value={supplierTaxId} onChange={(event) => setSupplierTaxId(event.target.value)} />
          </label>
          <label className="contact-field">
            <span>Venditore collegato (fornitore interno)</span>
            <select value={supplierLinkedSellerId} onChange={(event) => setSupplierLinkedSellerId(event.target.value)}>
              <option value="">Nessun venditore collegato</option>
              {data.sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.name}</option>)}
            </select>
          </label>
          <label className="contact-field">
            <span>Giorni per il pagamento</span>
            <input min="0" max="365" placeholder="Esempio: 10" type="number" value={supplierPaymentTerms} onChange={(event) => setSupplierPaymentTerms(event.target.value)} />
          </label>
          <label className="supplier-cash-default contact-checkbox-field">
            <input checked={supplierRevenueTransferEnabled} onChange={(event) => setSupplierRevenueTransferEnabled(event.target.checked)} type="checkbox" />
            Calcola Venit acquisito e ceduto
          </label>
          <label className="supplier-cash-default contact-checkbox-field">
            <input checked={supplierCashUnregistered} onChange={(event) => setSupplierCashUnregistered(event.target.checked)} type="checkbox" />
            Sempre cash senza fattura
          </label>
          <label className="supplier-cash-default contact-checkbox-field">
            <input checked={supplierPaidOnDelivery} onChange={(event) => setSupplierPaidOnDelivery(event.target.checked)} type="checkbox" />
            Già pagato alla consegna
          </label>
          <div className="contact-form-actions">
            <button className="button button-primary" type="submit">{editingSupplierId ? 'Salva modifiche' : 'Aggiungi fornitore'}</button>
            {editingSupplierId ? <button type="button" onClick={cancelSupplierEdit}>Annulla</button> : null}
          </div>
        </form>
        <div className="record-list">{data.suppliers.map((supplier) => {
          const invoices = data.invoices.filter((item) => item.supplierId === supplier.id)
          const matchingSeller = bestContactNameMatch(
            supplier.name,
            data.sellers,
          )
          const linkedSeller =
            matchingSeller ??
            data.sellers.find((seller) => seller.id === supplier.linkedSellerId)
          const turnover = invoices.reduce(
            (sum, item) => sum + item.total,
            0,
          )
          const outstanding = invoices.reduce(
            (sum, item) =>
              sum +
              Math.max(
                0,
                item.total - (item.settled ? item.total : item.paidAmount),
              ),
            0,
          )
          return <div className="record-card supplier-card" key={supplier.id}><span><strong>{supplier.name}</strong><small>{supplier.taxId || 'P.IVA non indicata'} · {invoices.length} fatture</small></span><span><small>{linkedSeller ? `Fornitore interno: ${linkedSeller.name}` : 'Fornitore esterno'}</small><small>{supplier.sellerRevenueTransferEnabled ? 'Calcola Venit acquisito/ceduto' : 'Escluso dal Venit acquisito/ceduto'}</small><small>Pagamento entro {supplier.paymentTermsDays} giorni</small><small>{supplier.cashUnregisteredByDefault ? 'Cash senza fattura' : supplier.paidOnDeliveryByDefault ? 'Già pagato alla consegna' : 'Pagamento normale'}</small></span><span className="supplier-card-financials"><small className="supplier-turnover">Fatturato <strong>{money(turnover)}</strong></small><span className="supplier-outstanding"><small>Rimane da pagare</small><strong>{money(outstanding)}</strong></span><span className="supplier-card-actions"><button type="button" onClick={() => editSupplier(supplier)}>Modifica</button><RowDeleteButton onConfirm={() => updateAccounting((current) => ({ ...current, suppliers: current.suppliers.filter((item) => item.id !== supplier.id) }))} /></span></span></div>
        })}</div>
      </article>
    </section>
  )
}

function normalizedExpenseDescription(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function isRentPaymentDescription(value: string) {
  return normalizedExpenseDescription(value)
    .split(' ')
    .some((word) => word === 'affitto' || word === 'affitti')
}

function isExpenseControlPayment(
  expense: AccountingExpense,
  kind: ExpenseControlKind,
) {
  if (kind === 'accountant') {
    const description = normalizedExpenseDescription(expense.description)
    return (
      expense.type === 'contabile' ||
      description.split(' ').some((word) =>
        ['contabile', 'commercialista'].includes(word),
      )
    )
  }
  return (
    expense.type === 'affitto' ||
    isRentPaymentDescription(expense.description)
  )
}

function expenseControlTotals(
  invoices: ExpenseControlInvoice[],
  expenses: AccountingExpense[],
  kind: ExpenseControlKind,
) {
  const invoiceTotal = roundMoney(
    invoices
      .filter((invoice) => invoice.kind === kind)
      .reduce((sum, invoice) => sum + invoice.amount, 0),
  )
  const paymentTotal = roundMoney(
    expenses
      .filter((expense) => isExpenseControlPayment(expense, kind))
      .reduce((sum, expense) => sum + expense.amount, 0),
  )
  const balance = roundMoney(paymentTotal - invoiceTotal)
  return {
    invoiceTotal,
    paymentTotal,
    balance,
    status:
      balance > 0 ? 'In anticipo' : balance < 0 ? 'In ritardo' : 'In pari',
  }
}

function expenseControlDate(value: string) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('it-IT').format(
    new Date(`${value}T12:00:00`),
  )
}

function ExpenseControlPage({
  kind,
  onBack,
}: {
  kind: ExpenseControlKind
  onBack: () => void
}) {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const title = kind === 'rent' ? 'Affitti' : 'Contabile'
  const eyebrow = kind === 'rent' ? 'SITUAZIONE AFFITTI' : 'SITUAZIONE CONTABILE'
  const defaultInvoiceDescription =
    kind === 'rent' ? 'Canone di affitto' : 'Fattura contabile'
  const defaultPaymentDescription =
    kind === 'rent' ? 'Affitto' : 'Pagamento contabile'
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceSupplier, setInvoiceSupplier] = useState('')
  const [invoiceDescription, setInvoiceDescription] = useState(
    defaultInvoiceDescription,
  )
  const [invoiceAmount, setInvoiceAmount] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(today())
  const [invoiceDueDate, setInvoiceDueDate] = useState(addDays(today(), 10))
  const [invoiceNotes, setInvoiceNotes] = useState('')
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null)
  const [paymentDescription, setPaymentDescription] = useState(
    defaultPaymentDescription,
  )
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today())
  const [paymentNotes, setPaymentNotes] = useState('')
  const invoices = useMemo(
    () =>
      data.expenseControlInvoices
        .filter((invoice) => invoice.kind === kind)
        .sort(
          (left, right) =>
            right.date.localeCompare(left.date) ||
            right.id.localeCompare(left.id),
        ),
    [data.expenseControlInvoices, kind],
  )
  const payments = useMemo(
    () =>
      data.expenses
        .filter((expense) => isExpenseControlPayment(expense, kind))
        .sort(
          (left, right) =>
            right.date.localeCompare(left.date) ||
            right.id.localeCompare(left.id),
        ),
    [data.expenses, kind],
  )
  const totals = expenseControlTotals(
    data.expenseControlInvoices,
    data.expenses,
    kind,
  )

  function resetInvoiceForm() {
    setEditingInvoiceId(null)
    setInvoiceNumber('')
    setInvoiceSupplier('')
    setInvoiceDescription(defaultInvoiceDescription)
    setInvoiceAmount('')
    setInvoiceDate(today())
    setInvoiceDueDate(addDays(today(), 10))
    setInvoiceNotes('')
  }

  function resetPaymentForm() {
    setEditingPaymentId(null)
    setPaymentDescription(defaultPaymentDescription)
    setPaymentAmount('')
    setPaymentDate(today())
    setPaymentNotes('')
  }

  function saveInvoice(event: FormEvent) {
    event.preventDefault()
    const amount = numberValue(invoiceAmount)
    if (amount <= 0) return
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        const invoice: ExpenseControlInvoice = {
          id: editingInvoiceId ?? createId(`expense-control-${kind}`),
          companyId,
          kind,
          number: invoiceNumber.trim(),
          supplierName: invoiceSupplier.trim(),
          description:
            invoiceDescription.trim() || defaultInvoiceDescription,
          amount,
          date: invoiceDate,
          dueDate: invoiceDueDate,
          notes: invoiceNotes.trim(),
        }
        return {
          ...current,
          expenseControlInvoices: editingInvoiceId
            ? current.expenseControlInvoices.map((item) =>
                item.id === editingInvoiceId ? invoice : item,
              )
            : [invoice, ...current.expenseControlInvoices],
        }
      }),
    )
    resetInvoiceForm()
  }

  function editInvoice(invoice: ExpenseControlInvoice) {
    setEditingInvoiceId(invoice.id)
    setInvoiceNumber(invoice.number)
    setInvoiceSupplier(invoice.supplierName)
    setInvoiceDescription(invoice.description)
    setInvoiceAmount(String(invoice.amount))
    setInvoiceDate(invoice.date)
    setInvoiceDueDate(invoice.dueDate)
    setInvoiceNotes(invoice.notes)
  }

  function savePayment(event: FormEvent) {
    event.preventDefault()
    const amount = numberValue(paymentAmount)
    if (amount <= 0) return
    const enteredDescription =
      paymentDescription.trim() || defaultPaymentDescription
    const description =
      kind === 'rent' &&
      !isRentPaymentDescription(enteredDescription)
        ? `Affitto - ${enteredDescription}`
        : enteredDescription
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => ({
        ...current,
        expenses: editingPaymentId
          ? current.expenses.map((expense) =>
              expense.id === editingPaymentId
                ? {
                    ...expense,
                    type: kind === 'accountant' ? 'contabile' : 'affitto',
                    description,
                    amount,
                    date: paymentDate,
                    recurrence: 'once',
                    recurrenceEndDate: null,
                    notes: paymentNotes.trim(),
                    settled: true,
                  }
                : expense,
            )
          : [
              {
                id: createId('expense'),
                companyId,
                allocationSellerIds: [],
                attachmentImages: [],
                type: kind === 'accountant' ? 'contabile' : 'affitto',
                description,
                sellerId: null,
                sellerName: '',
                amount,
                date: paymentDate,
                recurrence: 'once',
                recurrenceEndDate: null,
                notes: paymentNotes.trim(),
                settled: true,
              },
              ...current.expenses,
            ],
      })),
    )
    resetPaymentForm()
  }

  function editPayment(expense: AccountingExpense) {
    setEditingPaymentId(expense.id)
    setPaymentDescription(expense.description)
    setPaymentAmount(String(expense.amount))
    setPaymentDate(expense.date)
    setPaymentNotes(expense.notes)
  }

  if (!data.company) {
    return (
      <section className="page-stack">
        <button className="button button-secondary" onClick={onBack} type="button">
          Torna alla Contabilità manuale
        </button>
      </section>
    )
  }

  return (
    <section className="page-stack expense-control-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          <p>
            Le fatture di controllo restano separate dai calcoli. I pagamenti
            sono le stesse uscite manuali dell'Archivio mensile.
          </p>
        </div>
        <button className="button button-secondary" onClick={onBack} type="button">
          Torna alla Contabilità manuale
        </button>
      </header>

      <div className="expense-control-summary">
        <article className="entity-stat-card report-cyan">
          <span className="eyebrow">FATTURE RICEVUTE</span>
          <strong>{money(totals.invoiceTotal)}</strong>
          <span>
            {invoices.length}{' '}
            {invoices.length === 1
              ? 'fattura registrata'
              : 'fatture registrate'}
          </span>
        </article>
        <article className="entity-stat-card report-violet">
          <span className="eyebrow">PAGAMENTI EFFETTUATI</span>
          <strong>{money(totals.paymentTotal)}</strong>
          <span>
            {payments.length}{' '}
            {payments.length === 1
              ? 'uscita manuale collegata'
              : 'uscite manuali collegate'}
          </span>
        </article>
        <article
          className={`entity-stat-card ${
            totals.balance > 0
              ? 'report-green'
              : totals.balance < 0
                ? 'report-red'
                : 'report-cyan'
          }`}
        >
          <span className="eyebrow">SITUAZIONE</span>
          <strong>{totals.status}</strong>
          <span>{money(Math.abs(totals.balance))}</span>
        </article>
      </div>

      <div className="expense-control-columns">
        <article className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">DOCUMENTI RICEVUTI</span>
              <h2>Registra fattura {title.toLocaleLowerCase()}</h2>
            </div>
          </div>
          <form className="form-grid expense-control-form" onSubmit={saveInvoice}>
            <label>
              Numero fattura
              <input
                onChange={(event) => setInvoiceNumber(event.target.value)}
                placeholder="Numero"
                value={invoiceNumber}
              />
            </label>
            <label>
              Fornitore / locatore
              <input
                onChange={(event) => setInvoiceSupplier(event.target.value)}
                placeholder="Nome"
                value={invoiceSupplier}
              />
            </label>
            <label>
              Descrizione
              <input
                onChange={(event) => setInvoiceDescription(event.target.value)}
                required
                value={invoiceDescription}
              />
            </label>
            <label>
              Importo
              <input
                inputMode="decimal"
                onChange={(event) => setInvoiceAmount(event.target.value)}
                placeholder="0,00"
                required
                value={invoiceAmount}
              />
            </label>
            <label>
              Data fattura
              <input
                onChange={(event) => setInvoiceDate(event.target.value)}
                required
                type="date"
                value={invoiceDate}
              />
            </label>
            <label>
              Scadenza
              <input
                min={invoiceDate}
                onChange={(event) => setInvoiceDueDate(event.target.value)}
                type="date"
                value={invoiceDueDate}
              />
            </label>
            <label className="expense-control-notes">
              Note
              <textarea
                onChange={(event) => setInvoiceNotes(event.target.value)}
                placeholder="Facoltative"
                value={invoiceNotes}
              />
            </label>
            <div className="form-actions expense-control-actions">
              {editingInvoiceId && (
                <button
                  className="button button-secondary"
                  onClick={resetInvoiceForm}
                  type="button"
                >
                  Annulla
                </button>
              )}
              <button className="button button-primary" type="submit">
                {editingInvoiceId ? 'Salva modifica' : 'Registra fattura'}
              </button>
            </div>
          </form>
        </article>

        <article className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">USCITA MANUALE</span>
              <h2>Registra pagamento</h2>
            </div>
          </div>
          <form className="form-grid expense-control-form" onSubmit={savePayment}>
            <label>
              Descrizione
              <input
                onChange={(event) => setPaymentDescription(event.target.value)}
                required
                value={paymentDescription}
              />
            </label>
            <label>
              Importo pagato
              <input
                inputMode="decimal"
                onChange={(event) => setPaymentAmount(event.target.value)}
                placeholder="0,00"
                required
                value={paymentAmount}
              />
            </label>
            <label>
              Data pagamento
              <input
                onChange={(event) => setPaymentDate(event.target.value)}
                required
                type="date"
                value={paymentDate}
              />
            </label>
            <label className="expense-control-notes">
              Note
              <textarea
                onChange={(event) => setPaymentNotes(event.target.value)}
                placeholder="Facoltative"
                value={paymentNotes}
              />
            </label>
            <div className="form-actions expense-control-actions">
              {editingPaymentId && (
                <button
                  className="button button-secondary"
                  onClick={resetPaymentForm}
                  type="button"
                >
                  Annulla
                </button>
              )}
              <button className="button button-primary" type="submit">
                {editingPaymentId ? 'Salva modifica' : 'Registra pagamento'}
              </button>
            </div>
          </form>
          <p className="expense-control-help">
            {kind === 'rent'
              ? 'Il pagamento viene salvato nell’Archivio mensile con descrizione Affitto.'
              : 'Il pagamento viene salvato nell’Archivio mensile come costo contabile.'}
          </p>
        </article>
      </div>

      <article className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">ARCHIVIO AUTONOMO</span>
            <h2>Fatture {title.toLocaleLowerCase()}</h2>
          </div>
          <span className="count-pill">{invoices.length}</span>
        </div>
        {invoices.length > 0 ? (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Scadenza</th>
                  <th>Numero</th>
                  <th>Fornitore</th>
                  <th>Descrizione</th>
                  <th>Importo</th>
                  <th>Azioni</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td>{expenseControlDate(invoice.date)}</td>
                    <td>{expenseControlDate(invoice.dueDate)}</td>
                    <td>{invoice.number || '—'}</td>
                    <td>{invoice.supplierName || '—'}</td>
                    <td>
                      <strong>{invoice.description}</strong>
                      {invoice.notes && <small>{invoice.notes}</small>}
                    </td>
                    <td>{money(invoice.amount)}</td>
                    <td>
                      <button onClick={() => editInvoice(invoice)} type="button">
                        Modifica
                      </button>
                      <RowDeleteButton
                        onConfirm={() =>
                          updateAccounting((current) => ({
                            ...current,
                            expenseControlInvoices:
                              current.expenseControlInvoices.filter(
                                (item) => item.id !== invoice.id,
                              ),
                          }))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state compact-empty">
            <strong>Nessuna fattura registrata</strong>
            <span>Usa il modulo sopra per aggiungere la prima fattura.</span>
          </div>
        )}
      </article>

      <article className="panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">ARCHIVIO MENSILE</span>
            <h2>Pagamenti collegati</h2>
          </div>
          <span className="count-pill">{payments.length}</span>
        </div>
        {payments.length > 0 ? (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Descrizione</th>
                  <th>Note</th>
                  <th>Importo</th>
                  <th>Azioni</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((expense) => (
                  <tr key={expense.id}>
                    <td>{expenseControlDate(expense.date)}</td>
                    <td>{expense.description}</td>
                    <td>{expense.notes || '—'}</td>
                    <td>{money(expense.amount)}</td>
                    <td>
                      <button onClick={() => editPayment(expense)} type="button">
                        Modifica
                      </button>
                      <RowDeleteButton
                        onConfirm={() =>
                          updateAccounting((current) => ({
                            ...current,
                            expenses: current.expenses.filter(
                              (item) => item.id !== expense.id,
                            ),
                          }))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state compact-empty">
            <strong>Nessun pagamento collegato</strong>
            <span>
              Registra un pagamento qui oppure nell'Archivio mensile.
            </span>
          </div>
        )}
      </article>
    </section>
  )
}

function ExpensesPanel({
  onOpenControl,
}: {
  onOpenControl: (kind: ExpenseControlKind) => void
}) {
  const { state, updateAccounting } = useAppStore()
  const data = activeAccounting(state.accounting)
  const [expenseDescription, setExpenseDescription] = useState('')
  const [expenseAmount, setExpenseAmount] = useState('')
  const [expenseNotes, setExpenseNotes] = useState('')
  const [expenseType, setExpenseType] =
    useState<AccountingExpense['type']>('tassa')
  const [expenseDate, setExpenseDate] = useState(today())
  const [expenseRecurrence, setExpenseRecurrence] =
    useState<AccountingExpense['recurrence']>('once')
  const [expenseEndDate, setExpenseEndDate] = useState('')
  const [expenseSellerId, setExpenseSellerId] = useState('')
  const [lastExpenseAllocation, setLastExpenseAllocation] = useStoredFilters(
    `accounting-expense-allocation:${data.company?.id ?? 'none'}`,
    { sellerIds: [] as string[] },
  )
  const expenseCompanyId = data.company?.id ?? 'none'
  const [expenseAllocation, setExpenseAllocation] = useState(() => ({
    companyId: expenseCompanyId,
    sellerIds: lastExpenseAllocation.sellerIds,
  }))
  const rawExpenseAllocationSellerIds =
    expenseAllocation.companyId === expenseCompanyId
      ? expenseAllocation.sellerIds
      : lastExpenseAllocation.sellerIds
  const setExpenseAllocationSellerIds = (sellerIds: string[]) =>
    setExpenseAllocation({ companyId: expenseCompanyId, sellerIds })
  const [expenseAttachmentImages, setExpenseAttachmentImages] = useState<
    string[]
  >([])
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null)
  const expenseAllocationSellerIds = editingExpenseId
    ? rawExpenseAllocationSellerIds
    : rawExpenseAllocationSellerIds.filter((sellerId) =>
        data.sellers.some((seller) => seller.id === sellerId),
      )
  const [rentalProperty, setRentalProperty] = useState('')
  const [rentalTotal, setRentalTotal] = useState('')
  const [rentalNotes, setRentalNotes] = useState('')
  const [rentalAllocationSellerIds, setRentalAllocationSellerIds] =
    useState<string[]>([])
  const [rentalAttachmentImages, setRentalAttachmentImages] = useState<
    string[]
  >([])
  const [editingRentalId, setEditingRentalId] = useState<string | null>(null)
  const [accountantDescription, setAccountantDescription] = useState('')
  const [accountantTotal, setAccountantTotal] = useState('')
  const [
    accountantAllocationSellerIds,
    setAccountantAllocationSellerIds,
  ] = useState<string[]>([])
  const isDirectPaymentType =
    expenseType === 'affitto' || expenseType === 'stipendio'

  function changeExpenseType(type: AccountingExpense['type']) {
    setExpenseType(type)
    setExpenseDescription((current) => {
      const isPreset =
        current === 'Affitti' || current === 'Stipendi'
      if (type === 'affitto') return !current || isPreset ? 'Affitti' : current
      if (type === 'stipendio') {
        return !current || isPreset ? 'Stipendi' : current
      }
      return isPreset ? '' : current
    })
    if (type === 'affitto' || type === 'stipendio') {
      setExpenseRecurrence('once')
      setExpenseEndDate('')
    }
  }

  function addExpense(event: FormEvent) {
    event.preventDefault()
    const seller = data.sellers.find((item) => item.id === expenseSellerId)
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => ({
        ...current,
        expenses: editingExpenseId
          ? current.expenses.map((expense) =>
              expense.id === editingExpenseId
                ? {
                    ...expense,
                    allocationSellerIds:
                      expenseType === 'stipendio'
                        ? []
                        : expenseAllocationSellerIds,
                    attachmentImages: expenseAttachmentImages,
                    type: expenseType,
                    description: expenseDescription.trim(),
                    sellerId:
                      expenseType === 'stipendio' ? seller?.id ?? null : null,
                    sellerName:
                      expenseType === 'stipendio' ? seller?.name ?? '' : '',
                    amount: numberValue(expenseAmount),
                    date: expenseDate,
                    recurrence: isDirectPaymentType
                      ? 'once'
                      : expenseRecurrence,
                    recurrenceEndDate: isDirectPaymentType
                      ? null
                      : expenseEndDate || null,
                    notes: expenseNotes.trim(),
                    settled: isDirectPaymentType
                      ? true
                      : expense.settled,
                  }
                : expense,
            )
          : [
              {
                id: createId('expense'),
                companyId,
                allocationSellerIds:
                  expenseType === 'stipendio'
                    ? []
                    : expenseAllocationSellerIds,
                attachmentImages: expenseAttachmentImages,
                type: expenseType,
                description: expenseDescription.trim(),
                sellerId:
                  expenseType === 'stipendio' ? seller?.id ?? null : null,
                sellerName:
                  expenseType === 'stipendio' ? seller?.name ?? '' : '',
                amount: numberValue(expenseAmount),
                date: expenseDate,
                recurrence: isDirectPaymentType
                  ? 'once'
                  : expenseRecurrence,
                recurrenceEndDate: isDirectPaymentType
                  ? null
                  : expenseEndDate || null,
                notes: expenseNotes.trim(),
                settled: isDirectPaymentType,
              },
              ...current.expenses,
            ],
      })),
    )
    setEditingExpenseId(null)
    setExpenseDescription('')
    setExpenseAmount('')
    setExpenseNotes('')
    setExpenseDate(today())
    setExpenseRecurrence('once')
    setExpenseEndDate('')
    setExpenseSellerId('')
    if (expenseType !== 'stipendio') {
      setLastExpenseAllocation({ sellerIds: expenseAllocationSellerIds })
    } else {
      setExpenseAllocationSellerIds(lastExpenseAllocation.sellerIds)
    }
    setExpenseAttachmentImages([])
  }

  function editExpense(expense: AccountingExpense) {
    setEditingExpenseId(expense.id)
    setExpenseType(expense.type)
    setExpenseDescription(expense.description)
    setExpenseAmount(String(expense.amount))
    setExpenseNotes(expense.notes)
    setExpenseDate(expense.date)
    setExpenseRecurrence(expense.recurrence)
    setExpenseEndDate(expense.recurrenceEndDate ?? '')
    setExpenseSellerId(expense.sellerId ?? '')
    setExpenseAllocationSellerIds(expense.allocationSellerIds)
    setExpenseAttachmentImages(expense.attachmentImages)
  }

  async function uploadExpenseAttachments(
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    const images = await Promise.all(files.map(fileAttachmentDataUrl))
    setExpenseAttachmentImages((current) => [...current, ...images])
    event.target.value = ''
  }

  function addRental(event: FormEvent) {
    event.preventDefault()
    const total = numberValue(rentalTotal)
    const vat = splitVat(total, 22)
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        if (editingRentalId) {
          return {
            ...current,
            rentals: current.rentals.map((rental) =>
              rental.id === editingRentalId
                ? {
                    ...rental,
                    allocationSellerIds: rentalAllocationSellerIds,
                    attachmentImages: rentalAttachmentImages,
                    property: rentalProperty.trim(),
                    notes: rentalNotes.trim(),
                    total,
                    taxableAmount: vat.taxableAmount,
                    vat: vat.vat,
                    paidAmount: rental.settled
                      ? total
                      : Math.min(rental.paidAmount, total),
                  }
                : rental,
            ),
          }
        }
        const rental: Rental = {
          id: createId('rental'),
          companyId,
          allocationSellerIds: rentalAllocationSellerIds,
          attachmentImages: rentalAttachmentImages,
          property: rentalProperty.trim(),
          notes: rentalNotes.trim(),
          tenant: '',
          total,
          vatRate: 22,
          taxableAmount: vat.taxableAmount,
          vat: vat.vat,
          date: today(),
          period: new Intl.DateTimeFormat('it-IT', {
            month: 'long',
            year: 'numeric',
          }).format(new Date()),
          settled: false,
          paidAmount: 0,
          paymentDate: null,
          paymentMethod: null,
        }
        return { ...current, rentals: [rental, ...current.rentals] }
      }),
    )
    setEditingRentalId(null)
    setRentalProperty('')
    setRentalTotal('')
    setRentalNotes('')
    setRentalAllocationSellerIds([])
    setRentalAttachmentImages([])
  }

  function editRental(rental: Rental) {
    setEditingRentalId(rental.id)
    setRentalProperty(rental.property)
    setRentalTotal(String(rental.total))
    setRentalNotes(rental.notes)
    setRentalAllocationSellerIds(rental.allocationSellerIds)
    setRentalAttachmentImages(rental.attachmentImages)
  }

  async function uploadRentalAttachments(
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    const images = await Promise.all(files.map(fileAttachmentDataUrl))
    setRentalAttachmentImages((current) => [...current, ...images])
    event.target.value = ''
  }

  function addAccountantInvoice(event: FormEvent) {
    event.preventDefault()
    const total = numberValue(accountantTotal)
    const vat = splitVat(total, 22)
    updateAccounting((current) =>
      mutateCompany(current, (companyId) => {
        const invoice: AccountantInvoice = {
          id: createId('accountant-invoice'),
          companyId,
          allocationSellerIds: accountantAllocationSellerIds,
          description: accountantDescription.trim(),
          number: '',
          total,
          vatRate: 22,
          taxableAmount: vat.taxableAmount,
          vat: vat.vat,
          date: today(),
          dueDate: addDays(today(), 10),
          settled: false,
          paidAmount: 0,
          paymentDate: null,
          paymentMethod: null,
        }
        return {
          ...current,
          accountantInvoices: [invoice, ...current.accountantInvoices],
        }
      }),
    )
    setAccountantDescription('')
    setAccountantTotal('')
    setAccountantAllocationSellerIds([])
  }

  const rentControl = expenseControlTotals(
    data.expenseControlInvoices,
    data.expenses,
    'rent',
  )
  const accountantControl = expenseControlTotals(
    data.expenseControlInvoices,
    data.expenses,
    'accountant',
  )

  return (
    <section className="expense-grid">
      <article className="panel expense-control-overview">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">CONTROLLO RAPIDO</span>
            <h2>Situazione Affitti e Contabile</h2>
            <p>
              Le fatture servono al controllo rapido; i pagamenti sono uscite
              manuali e partecipano ai Costi complessivi.
            </p>
          </div>
        </div>
        <div className="expense-control-card-grid">
          {[
            {
              kind: 'rent' as const,
              title: 'Affitti',
              totals: rentControl,
              detail: 'Pagamenti con descrizione Affitto o Affitti',
            },
            {
              kind: 'accountant' as const,
              title: 'Contabile',
              totals: accountantControl,
              detail: 'Pagamenti registrati come costo contabile',
            },
          ].map((item) => (
            <button
              className={`expense-control-card ${
                item.totals.balance > 0
                  ? 'report-green'
                  : item.totals.balance < 0
                    ? 'report-red'
                    : 'report-cyan'
              }`}
              key={item.kind}
              onClick={() => onOpenControl(item.kind)}
              type="button"
            >
              <span>
                <span className="eyebrow">{item.title.toLocaleUpperCase()}</span>
                <strong>{item.totals.status}</strong>
              </span>
              <span className="expense-control-card-balance">
                {money(Math.abs(item.totals.balance))}
              </span>
              <span className="expense-control-card-totals">
                <small>Fatture {money(item.totals.invoiceTotal)}</small>
                <small>Pagamenti {money(item.totals.paymentTotal)}</small>
              </span>
              <em>{item.detail} · Apri pagina</em>
            </button>
          ))}
        </div>
      </article>
      <article className="panel">
        <div className="panel-heading"><div><span className="eyebrow">USCITE</span><h2>Affitti, stipendi, tasse e altre spese</h2></div></div>
        <form className="inline-create-form vertical-form" onSubmit={addExpense}>
          <select
            value={expenseType}
            onChange={(event) =>
              changeExpenseType(
                event.target.value as AccountingExpense['type'],
              )
            }
          >
            <option value="affitto">Affitti</option>
            <option value="stipendio">Stipendi</option>
            <option value="tassa">Tassa</option>
            <option value="contabile">Costo contabile</option>
            <option value="altra">Altra spesa</option>
          </select>
          {expenseType === 'stipendio' && (
            <select required value={expenseSellerId} onChange={(event) => setExpenseSellerId(event.target.value)}>
              <option value="">Dipendente / venditrice</option>
              {data.sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.name}</option>)}
            </select>
          )}
          <input placeholder="Descrizione" required value={expenseDescription} onChange={(event) => setExpenseDescription(event.target.value)} />
          <input inputMode="decimal" placeholder="Importo" required value={expenseAmount} onChange={(event) => setExpenseAmount(event.target.value)} />
          <textarea placeholder="Nota (facoltativa), es. ACT verifica 3.000, pagato 1.000, saldo 2.000" value={expenseNotes} onChange={(event) => setExpenseNotes(event.target.value)} />
          <AttachmentEditor
            images={expenseAttachmentImages}
            label="Allega foto o documenti alla spesa"
            onRemove={(index) =>
              setExpenseAttachmentImages((current) =>
                current.filter((_, imageIndex) => imageIndex !== index),
              )
            }
            onUpload={uploadExpenseAttachments}
          />
          <label>
            {isDirectPaymentType
              ? 'Data pagamento effettivo'
              : 'Data spesa o inizio ricorrenza'}
            <input aria-label={isDirectPaymentType ? 'Data pagamento effettivo' : 'Data spesa o inizio ricorrenza'} type="date" required value={expenseDate} onChange={(event) => setExpenseDate(event.target.value)} />
          </label>
          {!isDirectPaymentType && (
            <select value={expenseRecurrence} onChange={(event) => setExpenseRecurrence(event.target.value as AccountingExpense['recurrence'])}>
              <option value="once">Spesa singola</option>
              <option value="monthly">Spesa fissa mensile</option>
            </select>
          )}
          {!isDirectPaymentType && expenseRecurrence === 'monthly' && (
            <label>Fine ricorrenza (facoltativa)<input type="date" min={expenseDate} value={expenseEndDate} onChange={(event) => setExpenseEndDate(event.target.value)} /></label>
          )}
          {expenseType !== 'stipendio' && (
            <SellerAllocationFields
              selectedSellerIds={expenseAllocationSellerIds}
              sellers={data.sellers}
              onChange={setExpenseAllocationSellerIds}
            />
          )}
          <div className="form-actions">
            {editingExpenseId && <button className="button button-secondary" type="button" onClick={() => {
              setEditingExpenseId(null)
              setExpenseDescription('')
              setExpenseAmount('')
              setExpenseNotes('')
              setExpenseDate(today())
              setExpenseRecurrence('once')
              setExpenseEndDate('')
              setExpenseSellerId('')
              setExpenseAllocationSellerIds(lastExpenseAllocation.sellerIds)
              setExpenseAttachmentImages([])
            }}>Annulla</button>}
            <button className="button button-primary" type="submit">{editingExpenseId ? 'Salva modifica' : 'Registra'}</button>
          </div>
        </form>
      </article>
      <article className="panel">
        <div className="panel-heading"><div><span className="eyebrow">CANONI</span><h2>Gestione affitti</h2><p>Questa sezione conserva fatture e IVA degli affitti, ma non entra nei Costi complessivi. Il pagamento effettivo va registrato in Uscite → Affitti.</p></div></div>
        <form className="inline-create-form vertical-form" onSubmit={addRental}>
          <input placeholder="Immobile / locale" required value={rentalProperty} onChange={(event) => setRentalProperty(event.target.value)} />
          <input inputMode="decimal" placeholder="Totale IVA inclusa" required value={rentalTotal} onChange={(event) => setRentalTotal(event.target.value)} />
          <textarea placeholder="Nota (facoltativa), es. ACT verifica 3.000, pagato 1.000, saldo 2.000" value={rentalNotes} onChange={(event) => setRentalNotes(event.target.value)} />
          <AttachmentEditor
            images={rentalAttachmentImages}
            label="Allega foto o documenti all'affitto"
            onRemove={(index) =>
              setRentalAttachmentImages((current) =>
                current.filter((_, imageIndex) => imageIndex !== index),
              )
            }
            onUpload={uploadRentalAttachments}
          />
          <SellerAllocationFields
            selectedSellerIds={rentalAllocationSellerIds}
            sellers={data.sellers}
            onChange={setRentalAllocationSellerIds}
          />
          <div className="form-actions">
            {editingRentalId && <button className="button button-secondary" type="button" onClick={() => {
              setEditingRentalId(null)
              setRentalProperty('')
              setRentalTotal('')
              setRentalNotes('')
              setRentalAllocationSellerIds([])
              setRentalAttachmentImages([])
            }}>Annulla</button>}
            <button className="button button-primary" type="submit">{editingRentalId ? 'Salva modifica' : 'Registra'}</button>
          </div>
        </form>
      </article>
      <article className="panel">
        <div className="panel-heading"><div><span className="eyebrow">PRESTAZIONI</span><h2>Fatture del contabile</h2><p>Questa sezione storica continua a partecipare ai calcoli. Per il solo controllo usa il riquadro Contabile sopra.</p></div></div>
        <form className="inline-create-form vertical-form" onSubmit={addAccountantInvoice}>
          <input placeholder="Descrizione" required value={accountantDescription} onChange={(event) => setAccountantDescription(event.target.value)} />
          <input inputMode="decimal" placeholder="Totale IVA inclusa" required value={accountantTotal} onChange={(event) => setAccountantTotal(event.target.value)} />
          <SellerAllocationFields
            selectedSellerIds={accountantAllocationSellerIds}
            sellers={data.sellers}
            onChange={setAccountantAllocationSellerIds}
          />
          <button className="button button-primary" type="submit">Registra</button>
        </form>
      </article>
      <MonthlyManualExpenseList
        accountantInvoices={data.accountantInvoices}
        expenses={data.expenses}
        onEditExpense={editExpense}
        onEditRental={editRental}
        onUpdateExpenses={(items) =>
          updateAccounting((current) => ({
            ...current,
            expenses: [
              ...current.expenses.filter(
                (expense) => expense.companyId !== current.activeCompanyId,
              ),
              ...items,
            ],
          }))
        }
        rentals={data.rentals}
        sellers={data.sellers}
      />
    </section>
  )
}

function AttachmentEditor({
  images,
  label,
  onUpload,
  onRemove,
}: {
  images: string[]
  label: string
  onUpload: (event: ChangeEvent<HTMLInputElement>) => void
  onRemove: (index: number) => void
}) {
  return (
    <div className="invoice-verification-actions">
      <label className="button button-secondary">
        {label}
        <input
          accept={attachmentAccept}
          hidden
          multiple
          onChange={(event) => void onUpload(event)}
          type="file"
        />
      </label>
      <small>
        {images.length === 0
          ? 'Nessun allegato.'
          : `${images.length} allegati.`}
      </small>
      {images.length > 0 && (
        <div className="review-photo-strip">
          {images.map((attachment, index) => (
            <AttachmentItem
              attachment={attachment}
              index={index}
              key={`${index}-${attachment.slice(0, 40)}`}
              onRemove={() => onRemove(index)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function AttachmentGallery({ images }: { images: string[] }) {
  if (images.length === 0) return null
  return (
    <>
      <small>
        {images.length}{' '}
        {images.length === 1 ? 'allegato' : 'allegati'}
      </small>
      <div className="review-photo-strip">
        {images.map((attachment, index) => (
          <AttachmentItem
            attachment={attachment}
            index={index}
            key={`${index}-${attachment.slice(0, 40)}`}
          />
        ))}
      </div>
    </>
  )
}

type ManualExpenseMonth = {
  key: string
  expenses: AccountingExpense[]
  rentals: Rental[]
  accountantInvoices: AccountantInvoice[]
}

function manualExpenseMonthKey(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : 'senza-data'
}

function manualExpenseMonthLabel(key: string) {
  if (key === 'senza-data') return 'Data non disponibile'
  const label = new Intl.DateTimeFormat('it-IT', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${key}-01T00:00:00Z`))
  return label.charAt(0).toLocaleUpperCase() + label.slice(1)
}

function MonthlyManualExpenseList({
  expenses,
  rentals,
  accountantInvoices,
  sellers,
  onEditExpense,
  onEditRental,
  onUpdateExpenses,
}: {
  expenses: AccountingExpense[]
  rentals: Rental[]
  accountantInvoices: AccountantInvoice[]
  sellers: AccountingSeller[]
  onEditExpense: (item: AccountingExpense) => void
  onEditRental: (item: Rental) => void
  onUpdateExpenses: (items: AccountingExpense[]) => void
}) {
  const months = useMemo(() => {
    const grouped = new Map<string, ManualExpenseMonth>()
    const month = (date: string) => {
      const key = manualExpenseMonthKey(date)
      const current = grouped.get(key)
      if (current) return current
      const created: ManualExpenseMonth = {
        key,
        expenses: [],
        rentals: [],
        accountantInvoices: [],
      }
      grouped.set(key, created)
      return created
    }

    expenses.forEach((item) => month(item.date).expenses.push(item))
    rentals.forEach((item) => month(item.date).rentals.push(item))
    accountantInvoices.forEach((item) =>
      month(item.date).accountantInvoices.push(item),
    )

    return [...grouped.values()].sort((left, right) => {
      if (left.key === 'senza-data') return 1
      if (right.key === 'senza-data') return -1
      return right.key.localeCompare(left.key)
    })
  }, [accountantInvoices, expenses, rentals])

  function updateExpenseCategory(
    categoryItems: AccountingExpense[],
    updatedItems: AccountingExpense[],
  ) {
    const categoryIds = new Set(categoryItems.map((item) => item.id))
    const updatedById = new Map(updatedItems.map((item) => [item.id, item]))
    onUpdateExpenses(
      expenses.flatMap((item) => {
        if (!categoryIds.has(item.id)) return [item]
        const updated = updatedById.get(item.id)
        return updated ? [updated] : []
      }),
    )
  }

  return (
    <article className="panel manual-expense-archive">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">ARCHIVIO MENSILE</span>
          <h2>Spese per mese di competenza</h2>
        </div>
      </div>
      {months.length === 0 ? (
        <p className="empty-state">Nessuna spesa manuale registrata.</p>
      ) : (
        <div className="monthly-expense-list">
          {months.map((month) => {
            const rentExpenses = month.expenses.filter((item) =>
              isExpenseControlPayment(item, 'rent'),
            )
            const rentExpenseIds = new Set(
              rentExpenses.map((item) => item.id),
            )
            const categories = [
              {
                key: 'stipendi',
                label: 'Stipendi',
                expenses: month.expenses.filter(
                  (item) =>
                    item.type === 'stipendio' && !rentExpenseIds.has(item.id),
                ),
                rentals: [] as Rental[],
                accountantInvoices: [] as AccountantInvoice[],
              },
              {
                key: 'tasse',
                label: 'Tasse',
                expenses: month.expenses.filter(
                  (item) =>
                    item.type === 'tassa' && !rentExpenseIds.has(item.id),
                ),
                rentals: [] as Rental[],
                accountantInvoices: [] as AccountantInvoice[],
              },
              {
                key: 'affitti',
                label: 'Affitti',
                expenses: rentExpenses,
                rentals: month.rentals,
                accountantInvoices: [] as AccountantInvoice[],
              },
              {
                key: 'contabile',
                label: 'Costi contabili',
                expenses: month.expenses.filter(
                  (item) =>
                    item.type === 'contabile' && !rentExpenseIds.has(item.id),
                ),
                rentals: [] as Rental[],
                accountantInvoices: month.accountantInvoices,
              },
              {
                key: 'altre',
                label: 'Altre spese',
                expenses: month.expenses.filter(
                  (item) =>
                    item.type === 'altra' && !rentExpenseIds.has(item.id),
                ),
                rentals: [] as Rental[],
                accountantInvoices: [] as AccountantInvoice[],
              },
            ]
              .map((category) => ({
                ...category,
                count:
                  category.expenses.length +
                  category.rentals.length +
                  category.accountantInvoices.length,
                total:
                  category.expenses.reduce(
                    (sum, item) => sum + item.amount,
                    0,
                  ) +
                  category.rentals.reduce(
                    (sum, item) => sum + item.total,
                    0,
                  ) +
                  category.accountantInvoices.reduce(
                    (sum, item) => sum + item.total,
                    0,
                  ),
              }))
              .filter((category) => category.count > 0)
            const monthTotal = categories.reduce(
              (sum, category) => sum + category.total,
              0,
            )
            const monthCount = categories.reduce(
              (sum, category) => sum + category.count,
              0,
            )

            return (
              <details className="monthly-expense-folder" key={month.key}>
                <summary className="monthly-expense-summary">
                  <span>
                    <strong>{manualExpenseMonthLabel(month.key)}</strong>
                    <small>
                      {monthCount}{' '}
                      {monthCount === 1 ? 'registrazione' : 'registrazioni'}
                    </small>
                  </span>
                  <strong>{money(monthTotal)}</strong>
                </summary>
                <div className="monthly-expense-categories">
                  {categories.map((category) => (
                    <details
                      className="monthly-expense-category"
                      key={category.key}
                    >
                      <summary className="monthly-expense-category-summary">
                        <span>
                          <strong>{category.label}</strong>
                          <small>
                            {category.count}{' '}
                            {category.count === 1
                              ? 'registrazione'
                              : 'registrazioni'}
                          </small>
                        </span>
                        <strong>{money(category.total)}</strong>
                      </summary>
                      <div className="monthly-expense-category-content">
                        {category.expenses.length > 0 && (
                          <ExpenseList
                            items={category.expenses}
                            sellers={sellers}
                            onEdit={onEditExpense}
                            onUpdate={(items) =>
                              updateExpenseCategory(category.expenses, items)
                            }
                          />
                        )}
                        {category.rentals.length > 0 && (
                          <SettlementList
                            items={category.rentals}
                            kind="rentals"
                            sellers={sellers}
                            onEditRental={onEditRental}
                          />
                        )}
                        {category.accountantInvoices.length > 0 && (
                          <SettlementList
                            items={category.accountantInvoices}
                            kind="accountantInvoices"
                            sellers={sellers}
                          />
                        )}
                      </div>
                    </details>
                  ))}
                </div>
              </details>
            )
          })}
        </div>
      )}
    </article>
  )
}

function ExpenseList({
  items,
  sellers,
  onEdit,
  onUpdate,
}: {
  items: AccountingExpense[]
  sellers: AccountingSeller[]
  onEdit: (item: AccountingExpense) => void
  onUpdate: (items: AccountingExpense[]) => void
}) {
  return <div className="record-list">{items.map((item) => <div className="record-card allocation-record-card" key={item.id}><span><strong>{item.description}</strong><small>{item.type} · {item.date}{item.sellerName ? ` · ${item.sellerName}` : ''}{item.recurrence === 'monthly' ? ` · mensile${item.recurrenceEndDate ? ` fino al ${item.recurrenceEndDate}` : ''}` : ''}</small>{item.notes && <small>Nota: {item.notes}</small>}<AttachmentGallery images={item.attachmentImages} /></span>{item.type !== 'stipendio' && <SellerAllocationFields compact selectedSellerIds={item.allocationSellerIds} sellers={sellers} onChange={(allocationSellerIds) => onUpdate(items.map((current) => current.id === item.id ? { ...current, allocationSellerIds } : current))} />}<span><strong>{money(item.amount)}{item.recurrence === 'monthly' ? '/mese' : ''}</strong><button type="button" onClick={() => onEdit(item)}>Modifica</button>{item.type === 'stipendio' || item.type === 'affitto' ? <small>Corrisposto</small> : <button type="button" onClick={() => onUpdate(items.map((current) => current.id === item.id ? { ...current, settled: !current.settled } : current))}>{item.settled ? 'Pagata' : 'Da pagare'}</button>}<RowDeleteButton onConfirm={() => onUpdate(items.filter((current) => current.id !== item.id))} /></span></div>)}</div>
}

function SettlementList({
  items,
  kind,
  sellers,
  onEditRental,
}: {
  items: Rental[] | AccountantInvoice[]
  kind: 'rentals' | 'accountantInvoices'
  sellers: AccountingSeller[]
  onEditRental?: (item: Rental) => void
}) {
  const { updateAccounting } = useAppStore()
  return <div className="record-list">{items.map((item) => {
    const label = 'property' in item ? item.property : item.description
    const notes = 'notes' in item ? item.notes : ''
    const attachmentImages =
      'attachmentImages' in item ? item.attachmentImages : []
    return <div className="record-card allocation-record-card" key={item.id}><span><strong>{label}</strong><small>{item.date} · IVA {money(item.vat)}</small>{notes && <small>Nota: {notes}</small>}<AttachmentGallery images={attachmentImages} /></span><SellerAllocationFields compact selectedSellerIds={item.allocationSellerIds} sellers={sellers} onChange={(allocationSellerIds) => updateAccounting((current) => ({ ...current, [kind]: current[kind].map((currentItem) => currentItem.id === item.id ? { ...currentItem, allocationSellerIds } : currentItem) }))} /><span><strong>{money(item.total)}</strong>{'property' in item && onEditRental && <button type="button" onClick={() => onEditRental(item)}>Modifica</button>}<button type="button" onClick={() => updateAccounting((current) => ({ ...current, [kind]: current[kind].map((currentItem) => currentItem.id === item.id ? { ...currentItem, settled: !currentItem.settled, paidAmount: currentItem.settled ? 0 : currentItem.total, paymentDate: currentItem.settled ? null : today(), paymentMethod: currentItem.settled ? null : 'Bonifico' } : currentItem) }))}>{item.settled ? 'Pagata' : 'Da pagare'}</button><RowDeleteButton onConfirm={() => updateAccounting((current) => ({ ...current, [kind]: current[kind].filter((currentItem) => currentItem.id !== item.id) }))} /></span></div>
  })}</div>
}

function SellerAllocationFields({
  sellers,
  selectedSellerIds,
  onChange,
  compact = false,
}: {
  sellers: AccountingSeller[]
  selectedSellerIds: string[]
  onChange: (sellerIds: string[]) => void
  compact?: boolean
}) {
  return (
    <fieldset className={`seller-allocation-fields${compact ? ' compact' : ''}`}>
      <legend>Ripartizione spesa</legend>
      {sellers.map((seller) => (
        <label className="checkbox-row" key={seller.id}>
          <input
            checked={selectedSellerIds.includes(seller.id)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selectedSellerIds, seller.id]
                  : selectedSellerIds.filter(
                      (sellerId) => sellerId !== seller.id,
                    ),
              )
            }
            type="checkbox"
          />
          {seller.name}
        </label>
      ))}
      <small>Nessuna selezione = tutti.</small>
    </fieldset>
  )
}
