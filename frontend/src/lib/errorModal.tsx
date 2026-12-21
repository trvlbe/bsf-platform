import { createContext, useContext, useState } from 'react'
import { ErrorModal } from '../components/ui/ErrorModal.js'

interface ErrorModalState { title: string; message: string }
interface ErrorModalCtx { showError: (title: string, message: string) => void }

const ErrorModalContext = createContext<ErrorModalCtx>({ showError: () => {} })

export function ErrorModalProvider({ children }: { children: React.ReactNode }) {
  const [error, setError] = useState<ErrorModalState | null>(null)

  return (
    <ErrorModalContext.Provider value={{ showError: (title, message) => setError({ title, message }) }}>
      {children}
      {error && <ErrorModal title={error.title} message={error.message} onClose={() => setError(null)} />}
    </ErrorModalContext.Provider>
  )
}

export function useErrorModal() { return useContext(ErrorModalContext) }
