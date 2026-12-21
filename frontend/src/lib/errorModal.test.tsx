import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ErrorModalProvider, useErrorModal } from './errorModal.js'

function TestConsumer() {
  const { showError } = useErrorModal()
  return <button onClick={() => showError('Generation failed', 'Argument `motifs` is missing.')}>Trigger</button>
}

describe('ErrorModalProvider / useErrorModal', () => {
  it('does not render a modal until showError is called', () => {
    render(<ErrorModalProvider><TestConsumer /></ErrorModalProvider>)
    expect(screen.queryByText('Generation failed')).not.toBeInTheDocument()
  })

  it('renders the modal with the given title and message after showError is called', () => {
    render(<ErrorModalProvider><TestConsumer /></ErrorModalProvider>)
    fireEvent.click(screen.getByText('Trigger'))
    expect(screen.getByText('Generation failed')).toBeInTheDocument()
    expect(screen.getByText('Argument `motifs` is missing.')).toBeInTheDocument()
  })

  it('dismisses the modal when its Close button is clicked', () => {
    render(<ErrorModalProvider><TestConsumer /></ErrorModalProvider>)
    fireEvent.click(screen.getByText('Trigger'))
    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByText('Generation failed')).not.toBeInTheDocument()
  })

  it('useErrorModal does not throw when used outside a provider', () => {
    expect(() => render(<TestConsumer />)).not.toThrow()
  })
})
