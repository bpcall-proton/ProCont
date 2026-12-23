import { useEffect, useRef, useState } from 'react'
import packageMetadata from '../package.json'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/AuthContext'
import { can, type Permission } from './auth/permissions'
import {
  AccountingIcon,
  DashboardIcon,
  LogoutIcon,
  PaidInvoicesIcon,
  ProductIcon,
  ProductionIcon,
  ReminderIcon,
  ReportsIcon,
  ScanIcon,
  SettingsIcon,
  StoreIcon,
} from './components/Icons'
import { Logo } from './components/Logo'
import { DataModeBadge, SyncBadge } from './components/StatusBadge'
import { DashboardPage } from './pages/DashboardPage'
import { AccountingPage } from './pages/AccountingPage'
import { AccountingVerificationPage } from './pages/AccountingVerificationPage'
import { InvoiceArchivePage } from './pages/InvoiceArchivePage'
import { LoginPage } from './pages/LoginPage'
import { PaidInvoicesPage } from './pages/PaidInvoicesPage'
import { ProductsPage } from './pages/ProductsPage'
import { ProductionPage } from './pages/ProductionPage'
import { ProductionVerificationPage } from './pages/ProductionVerificationPage'
import { ProductionWagesPage } from './pages/ProductionWagesPage'
import { ReviewPage } from './pages/ReviewPage'
import { RemindersPage } from './pages/RemindersPage'
import { ReportsPage } from './pages/ReportsPage'
import { SettingsPage } from './pages/SettingsPage'
import { StoresPage } from './pages/StoresPage'
import { TakingsArchivePage } from './pages/TakingsArchivePage'
import type { InterfaceLanguage } from './domain/types'
import { activeReminderCount, localToday } from './domain/reminders'
import { AppStoreProvider } from './store/AppStoreProvider'
import { useAppStore } from './store/AppStoreContext'
import { useEditNavigation } from './hooks/useEditNavigation'
import { VaultGate } from './security/VaultGate'
import { lockVault } from './security/vault'

type Page =
  | 'dashboard'
  | 'accounting'
  | 'invoiceArchive'
  | 'takingsArchive'
  | 'paidInvoices'
  | 'products'
  | 'production'
  | 'productionVerification'
  | 'productionWages'
  | 'accountingVerification'
  | 'reports'
  | 'stores'
  | 'review'
  | 'settings'
  | 'reminders'

const navigation: {
  id: Page
  label: Record<InterfaceLanguage, string>
  icon: typeof DashboardIcon
  permission: Permission
}[] = [
  {
    id: 'dashboard',
    label: { it: 'Panoramica', ro: 'Prezentare', en: 'Overview' },
    icon: DashboardIcon,
    permission: 'viewDashboard',
  },
  {
    id: 'accounting',
    label: { it: 'Contabilità', ro: 'Contabilitate', en: 'Accounting' },
    icon: AccountingIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'products',
    label: { it: 'Prodotti', ro: 'Produse', en: 'Products' },
    icon: ProductIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'production',
    label: {
      it: 'Costo prodotto',
      ro: 'Cost producție',
      en: 'Product cost',
    },
    icon: ProductionIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'productionVerification',
    label: {
      it: 'Verifica produzione',
      ro: 'Verificare producție',
      en: 'Production check',
    },
    icon: ScanIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'accountingVerification',
    label: {
      it: 'Verifica contabile',
      ro: 'Verificare contabilă',
      en: 'Accounting check',
    },
    icon: ScanIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'paidInvoices',
    label: {
      it: 'Fatture pagate',
      ro: 'Facturi plătite',
      en: 'Paid invoices',
    },
    icon: PaidInvoicesIcon,
    permission: 'manageAccounting',
  },
  {
    id: 'reports',
    label: { it: 'Statistiche', ro: 'Statistici', en: 'Reports' },
    icon: ReportsIcon,
    permission: 'viewReports',
  },
  {
    id: 'stores',
    label: {
      it: 'Punti vendita',
      ro: 'Puncte de vânzare',
      en: 'Stores',
    },
    icon: StoreIcon,
    permission: 'viewStores',
  },
  {
    id: 'review',
    label: {
      it: 'Documenti in arrivo',
      ro: 'Documente primite',
      en: 'Incoming documents',
    },
    icon: ScanIcon,
    permission: 'reviewDocuments',
  },
  {
    id: 'settings',
    label: { it: 'Impostazioni', ro: 'Setări', en: 'Settings' },
    icon: SettingsIcon,
    permission: 'manageSettings',
  },
  {
    id: 'reminders',
    label: { it: 'Promemoria', ro: 'Mementouri', en: 'Reminders' },
    icon: ReminderIcon,
    permission: 'manageAccounting',
  },
]

function Workspace() {
  const { user, signOut } = useAuth()
  const {
    state,
    loading,
    syncState,
    syncMessage,
    retrySync,
    setActiveAccountingCompany,
  } = useAppStore()
  const [page, setPage] = useState<Page>('dashboard')
  const [today, setToday] = useState(localToday)
  useEditNavigation()
  const reviewPresented = useRef(false)
  const language = state.dataSettings.language
  const activeCompany =
    state.accounting.companies.find(
      (company) => company.id === state.accounting.activeCompanyId,
    ) ?? state.accounting.companies[0]
  const activeStores = activeCompany
    ? state.stores.filter((store) => store.companyId === activeCompany.id).length
    : 0
  const reminderCount = activeReminderCount(
    state.accounting.reminders,
    activeCompany?.id,
    today,
  )
  const hasActiveReviewDocuments = state.reviewDocuments.some(
    (document) => document.companyId === activeCompany?.id,
  )

  useEffect(() => {
    const timer = window.setInterval(() => setToday(localToday()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (
      !loading &&
      !reviewPresented.current &&
      user &&
      can(user.role, 'reviewDocuments') &&
      hasActiveReviewDocuments
    ) {
      reviewPresented.current = true
      setPage('review')
    }
  }, [
    loading,
    state.accounting.activeCompanyId,
    hasActiveReviewDocuments,
    user,
  ])

  if (loading) {
    return (
      <div className="app-loading">
        <Logo />
        <span className="scanner-loader" />
      </div>
    )
  }

  const pages = {
    dashboard: <DashboardPage />,
    accounting: (
      <AccountingPage
        onOpenInvoiceArchive={() => setPage('invoiceArchive')}
        onOpenTakingsArchive={() => setPage('takingsArchive')}
      />
    ),
    invoiceArchive: (
      <InvoiceArchivePage onBack={() => setPage('accounting')} />
    ),
    takingsArchive: (
      <TakingsArchivePage onBack={() => setPage('accounting')} />
    ),
    products: <ProductsPage />,
    production: (
      <ProductionPage
        key={activeCompany?.id}
        onOpenWages={() => setPage('productionWages')}
      />
    ),
    productionWages: (
      <ProductionWagesPage
        key={activeCompany?.id}
        onBack={() => setPage('production')}
      />
    ),
    productionVerification: (
      <ProductionVerificationPage key={activeCompany?.id} />
    ),
    accountingVerification: (
      <AccountingVerificationPage key={activeCompany?.id} />
    ),
    paidInvoices: <PaidInvoicesPage />,
    reports: <ReportsPage />,
    stores: <StoresPage />,
    review: <ReviewPage />,
    settings: <SettingsPage />,
    reminders: <RemindersPage key={activeCompany?.id} />,
  }
  return (
    <div
      className="app-shell"
      data-background={state.dataSettings.background}
      data-text={state.dataSettings.textColor}
    >
      <aside className="sidebar">
        <Logo />
        <nav>
          {navigation
            .filter((item) =>
              user ? can(user.role, item.permission) : false,
            )
            .map(({ id, label, icon: Icon }) => (
            <button
              className={page === id ? 'active' : ''}
              key={id}
              onClick={() => setPage(id)}
              type="button"
            >
              <Icon />
              <span>{label[language]}</span>
              {id === 'review' &&
                state.review.pending + state.review.unrecognized > 0 && (
                  <small>
                    {state.review.pending + state.review.unrecognized}
                  </small>
                )}
              {id === 'reminders' && reminderCount > 0 && (
                <small
                  aria-label={`${reminderCount} promemoria da vedere`}
                  className="nav-alert-badge"
                >
                  {reminderCount}
                </small>
              )}
            </button>
            ))}
        </nav>
        <div className="sidebar-footer">
          <div className="user-summary">
            <span className="user-avatar">
              {user?.role === 'owner' ? 'TI' : 'CO'}
            </span>
            <span>
              <strong>
                {user?.role === 'owner'
                  ? language === 'it'
                    ? 'Titolare'
                    : language === 'ro'
                      ? 'Proprietar'
                      : 'Owner'
                  : language === 'it'
                    ? 'Contabile'
                    : language === 'ro'
                      ? 'Contabil'
                      : 'Accountant'}
              </strong>
              <small>{user?.preview ? 'Anteprima locale' : user?.email}</small>
            </span>
          </div>
          <div className="software-credit">
            <span>Ideatore del software</span>
            <strong>Bpcall S.r.l. © 2026 Moldavia</strong>
            <small>Versione {packageMetadata.version}</small>
            <a
              href="https://bpcall-proton.github.io/privacy.html"
              rel="noreferrer"
              target="_blank"
            >
              Privacy Policy
            </a>
          </div>
          <button
            className="logout-button"
            onClick={() => {
              lockVault()
              void signOut()
            }}
            type="button"
          >
            <LogoutIcon />
            {language === 'it'
              ? 'Esci'
              : language === 'ro'
                ? 'Ieșire'
                : 'Sign out'}
          </button>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <div className="topbar-company">
            <span>Azienda attiva</span>
            <select
              aria-label="Azienda attiva"
              onChange={(event) =>
                setActiveAccountingCompany(event.target.value)
              }
              value={activeCompany?.id ?? ''}
            >
              {state.accounting.companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
            <span>
              {activeStores} punti vendita · {state.accounting.companies.length}{' '}
              aziende · aggiornato{' '}
              {new Date(state.updatedAt).toLocaleTimeString('it-IT', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
          <div className="topbar-status">
            <SyncBadge
              message={syncMessage}
              mode={state.dataSettings.mode}
              state={syncState}
            />
            {syncState === 'error' && (
              <button
                className="sync-retry-button"
                onClick={() => void retrySync()}
                type="button"
              >
                Sincronizza / forza salvataggio
              </button>
            )}
            <DataModeBadge mode={state.dataSettings.mode} />
          </div>
        </header>
        <div className="page-container app-compact-scope">{pages[page]}</div>
      </main>
    </div>
  )
}

function SessionGate() {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="app-loading">
        <Logo />
        <span className="scanner-loader" />
      </div>
    )
  }

  if (!user) return <LoginPage />

  return (
    <AppStoreProvider key={user.id}>
      <Workspace />
    </AppStoreProvider>
  )
}

export default function App() {
  return (
    <VaultGate>
      <AuthProvider>
        <SessionGate />
      </AuthProvider>
    </VaultGate>
  )
}
