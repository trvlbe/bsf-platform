import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from './Button.js'

interface Props {
  title: string
  message: string
  onClose: () => void
}

export function ErrorModal({ title, message, onClose }: Props) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white rounded shadow-xl max-w-md w-full p-6">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="font-display font-semibold text-sm uppercase tracking-wide text-danger">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-charcoal-400 hover:text-charcoal-900 shrink-0">
            <X size={18} />
          </button>
        </div>
        <pre className="whitespace-pre-wrap break-words text-xs font-mono bg-charcoal-050 border border-charcoal-200 rounded p-3 max-h-64 overflow-y-auto select-text">
          {message}
        </pre>
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="ghost" size="sm" onClick={handleCopy}>{copied ? 'Copied!' : 'Copy'}</Button>
          <Button variant="secondary" size="sm" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  )
}
