import { RouterProvider } from 'react-router'
import { router } from './router.js'
import { AuthProvider } from './lib/auth.js'
import { ErrorModalProvider } from './lib/errorModal.js'

export default function App() {
  return (
    <AuthProvider>
      <ErrorModalProvider>
        <RouterProvider router={router} />
      </ErrorModalProvider>
    </AuthProvider>
  )
}
