import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { authenticationApi } from '@/lib/authenticationApi'
import type { LoginIdentitiesResponse, LoginIdentity } from '@/lib/adminApi.types'
import { identityAuthorizationURL, identityErrorKey } from '@/lib/identityAuth'
import { ldapBrowserCredentialsAllowed } from '@/lib/ldapBrowserOrigin'
import { clearOIDCTrial } from '@/lib/oidcTrialContext'

export type AccountProvider = NonNullable<LoginIdentitiesResponse['providers']>[number]
export type ProofAction = { kind: 'link'; provider: AccountProvider } | { kind: 'unlink'; identity: LoginIdentity }

/**
 * Linking or unlinking a login method behind a local password proof (and,
 * for a directory, its own credentials). Proofs live in component state
 * only: never in Query's mutation cache or browser storage.
 */
export function useProofAction() {
  const queryClient = useQueryClient()
  const [action, setAction] = useState<ProofAction | null>(null)
  const [password, setPassword] = useState('')
  const [directoryUsername, setDirectoryUsername] = useState('')
  const [directoryPassword, setDirectoryPassword] = useState('')
  const directoryBlocked = action?.kind === 'link' && action.provider.protocol === 'ldap' && !ldapBrowserCredentialsAllowed(window.location.origin)
  const [linked, setLinked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unlinked, setUnlinked] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => { request.current?.abort() }, [])

  function open(next: ProofAction) {
    setPassword('')
    setDirectoryUsername(''); setDirectoryPassword('')
    setError('')
    setAction(next)
  }
  function close() {
    if (busy) return
    setAction(null)
    setPassword('')
    setDirectoryUsername(''); setDirectoryPassword('')
    setError('')
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (action?.kind === 'link' && action.provider.protocol === 'ldap' && !ldapBrowserCredentialsAllowed(window.location.origin)) {
      setPassword(''); setDirectoryPassword(''); setError('ldap.errors.https')
      return
    }
    if (!action || !password || busy) return
    setBusy(true)
    setError('')
    const controller = new AbortController()
    request.current = controller
    const submittedFrom = window.location.pathname
    const proof = password
    const directoryProof = directoryPassword
    setPassword(''); setDirectoryPassword('')
    try {
      if (action.kind === 'link') {
        clearOIDCTrial()
        if (action.provider.protocol === 'ldap') {
          await authenticationApi.linkLDAP({ provider_id: action.provider.id, password: proof, username: directoryUsername.trim(), directory_password: directoryProof }, { signal: controller.signal })
          if (controller.signal.aborted || window.location.pathname !== submittedFrom) return
          setAction(null); setLinked(true); setUnlinked(false)
          await queryClient.invalidateQueries({ queryKey: ['auth', 'identities'] })
          return
        }
        const { data: response } = await authenticationApi.linkIdentity(proof, action.provider.id, { signal: controller.signal })
        if (controller.signal.aborted || window.location.pathname !== submittedFrom) return
        window.location.assign(identityAuthorizationURL(response.authorization_url))
      } else {
        await authenticationApi.unlinkIdentity(action.identity.id, proof, { signal: controller.signal })
        if (controller.signal.aborted || window.location.pathname !== submittedFrom) return
        setAction(null)
        setUnlinked(true); setLinked(false)
        await queryClient.invalidateQueries({ queryKey: ['auth', 'identities'] })
        // Unlinking may revoke this very session when it used the removed identity.
        await queryClient.invalidateQueries({ queryKey: ['auth', 'principal'] })
      }
    } catch (failure: unknown) {
      if (!controller.signal.aborted) setError(identityErrorKey(failure))
    } finally {
      setBusy(false)
    }
  }

  return {
    action, open, close, submit, busy, error, linked, unlinked, directoryBlocked,
    password, setPassword, directoryUsername, setDirectoryUsername, directoryPassword, setDirectoryPassword,
  }
}

export type ProofActionState = ReturnType<typeof useProofAction>
