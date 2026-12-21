import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ErrorModal } from './ErrorModal.js'

beforeEach(() => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
})

describe('ErrorModal', () => {
  it('renders the title and the full message as selectable text', () => {
    render(<ErrorModal title="Generation failed" message="Invalid `prisma.campaignArc.upsert()` invocation: Argument `motifs` is missing." onClose={() => {}} />)
    expect(screen.getByText('Generation failed')).toBeInTheDocument()
    expect(screen.getByText(/Argument `motifs` is missing/)).toBeInTheDocument()
  })

  it('calls onClose when the Close button is clicked', () => {
    const onClose = vi.fn()
    render(<ErrorModal title="Oops" message="Something broke" onClose={onClose} />)
    fireEvent.click(screen.getByText('Close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('copies the message to the clipboard and shows a confirmation when Copy is clicked', async () => {
    render(<ErrorModal title="Oops" message="Something broke" onClose={() => {}} />)
    fireEvent.click(screen.getByText('Copy'))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Something broke')
    await waitFor(() => expect(screen.getByText('Copied!')).toBeInTheDocument())
  })
})
