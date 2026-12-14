import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { standardUpstreamEcosystems } from '@/admin/operatorEcosystems'
import { useAppToast } from '@/components/Toast'
import type { UpstreamItem } from '@/components/UpstreamCard'
import { adminApi } from '@/lib/api'
import { defaultForwardCredentials, forwardsCredentialsToThirdParty, parseRepos, validRepos, validUpstreamURL } from '@/lib/upstreamGroups'
import type { AdminUpstreamListResponse, UpstreamMutationRequest } from '@/lib/adminApi.types'

import { normalizeProbeInterval } from './probeInterval'
import type { UpstreamRuntimeModel } from './runtimeModel'
import { emptyForm, identityChanged, isHTTPURL, utf8ByteLength, type SaveConfirmation, type UpstreamFieldErrors } from './upstreamForm'

interface CheckHooks {
  setBulkCheckSummary: (value: null) => void
  removeCheckFailure: (id: number) => void
}

/**
 * The add/edit Upstream dialog's state and its two mutations: the form, the
 * field errors, the APT repositories as typed, the confirmations a second
 * save accepts, and the saved row the dialog compares against. A save
 * reconciles into the list query through the runtime model.
 */
export function useUpstreamEditor(runtimeModel: UpstreamRuntimeModel, canWrite: boolean, checks: CheckHooks) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { setBulkCheckSummary, removeCheckFailure } = checks
  const cancelListRead = () => queryClient.cancelQueries({ queryKey: ['admin', 'upstreams'], exact: true })
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editId, setEditId] = useState<number | null>(null)
  const [form, setForm] = useState<UpstreamMutationRequest>(() => emptyForm(''))
  const [fieldErrors, setFieldErrors] = useState<UpstreamFieldErrors>({})
  // APT repositories as typed; parsed on save.
  const [reposText, setReposText] = useState('')
  // Warnings shown on the first save that the next save confirms.
  const [confirmations, setConfirmations] = useState<SaveConfirmation[]>([])


  const createMutation = useMutation({
    onMutate: cancelListRead,
    mutationFn: (request: UpstreamMutationRequest) => adminApi.createUpstream(request),
    onSuccess: ({ data: runtime }) => {
      setBulkCheckSummary(null)
      queryClient.setQueryData<AdminUpstreamListResponse>(
        ['admin', 'upstreams'],
        current => runtimeModel.applyMutation(current, { kind: 'saved', upstream: runtime }),
      )
      closeDialog()
      toast.show({ tone: 'success', message: t('upstreams.createdNamed', { name: runtime.name }) })
    },
  })
  const updateMutation = useMutation({
    onMutate: cancelListRead,
    mutationFn: ({ id, request }: { id: number; request: UpstreamMutationRequest }) => adminApi.updateUpstream(id, request),
    onSuccess: ({ data: runtime }) => {
      setBulkCheckSummary(null)
      queryClient.setQueryData<AdminUpstreamListResponse>(
        ['admin', 'upstreams'],
        current => runtimeModel.applyMutation(current, { kind: 'saved', upstream: runtime }),
      )
      removeCheckFailure(runtime.id)
      closeDialog()
      toast.show({ tone: 'success', message: t('upstreams.updatedNamed', { name: runtime.name }) })
    },
  })
  function closeDialog() {
    setDialogOpen(false)
    setEditId(null)
    setForm(emptyForm(''))
    setFieldErrors({})
    setReposText('')
    setConfirmations([])
  }

  function openCreate() {
    const ecosystem = (queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])?.items ?? [])[0]?.adapter_type ?? standardUpstreamEcosystems[0].id
    createMutation.reset()
    setForm(emptyForm(ecosystem))
    setFieldErrors({})
    setEditId(null)
    setDialogOpen(true)
  }

  function openEdit(item: UpstreamItem) {
    const runtime = (queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])?.items ?? []).find((candidate) => candidate.id === item.id)
    if (!runtime) return
    updateMutation.reset()
    setFieldErrors({})
    setConfirmations([])
    setEditId(runtime.id)
    setForm({ adapter_type: runtime.adapter_type, name: runtime.name, url: runtime.url, proxy: runtime.proxy, priority: runtime.priority, probe_mode: runtime.probe_mode, probe_interval: normalizeProbeInterval(runtime.probe_interval), via: runtime.via ?? '', forward_credentials: runtime.forward_credentials })
    setReposText((runtime.repos ?? []).join(', '))
    setDialogOpen(true)
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canWrite) return
    const normalized: UpstreamMutationRequest = {
      ...form,
      name: form.name.trim(),
      url: form.url.trim(),
      proxy: form.proxy.trim(),
      via: (form.via ?? '').trim(),
    }
    // Repositories belong to APT and client-token trust to Hugging Face.
    delete normalized.repos
    if (normalized.adapter_type === 'apt') normalized.repos = parseRepos(reposText)
    if (normalized.adapter_type !== 'huggingface') delete normalized.forward_credentials
    const nextErrors: UpstreamFieldErrors = {}
    if (!normalized.name) nextErrors.name = t('upstreams.nameRequired')
    else if (utf8ByteLength(normalized.name) > 128) {
      nextErrors.name = t('upstreams.nameTooLong')
    }
    if (!validUpstreamURL(normalized.url)) nextErrors.url = t('upstreams.invalidUrl')
    if (normalized.proxy && !isHTTPURL(normalized.proxy)) nextErrors.proxy = t('upstreams.invalidProxy')
    if (normalized.repos && !validRepos(normalized.repos)) nextErrors.repos = t('upstreams.invalidRepos')
    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    // A built-in whose identity changes becomes the operator's, and a host
    // other than huggingface.co that receives client tokens sees them: both
    // are confirmed by a second save.
    const needed: SaveConfirmation[] = []
    if (saved?.builtin && identityChanged(saved, normalized)) needed.push('detach')
    const trusted = normalized.forward_credentials ?? defaultForwardCredentials(normalized.url)
    if (normalized.adapter_type === 'huggingface' && forwardsCredentialsToThirdParty(normalized.url, trusted)
      && (!saved || !saved.forward_credentials || saved.url !== normalized.url)) needed.push('trust')
    if (needed.some(confirmation => !confirmations.includes(confirmation))) {
      setConfirmations(needed)
      return
    }
    setForm(normalized)
    if (editId !== null) updateMutation.mutate({ id: editId, request: normalized })
    else createMutation.mutate(normalized)
  }

  const isSaving = createMutation.isPending || updateMutation.isPending
  // Tarball URLs Depsilo issued name the npm upstream (its name, endpoint and
  // own proxy) they came from, so a lockfile that recorded them stops
  // resolving once any of them changes. The hint goes under the first changed
  // field of URL, proxy and name.
  const saved = editId !== null ? (queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])?.items ?? []).find(candidate => candidate.id === editId) : undefined
  const saveError = editId !== null ? updateMutation.error : createMutation.error
  return {
    dialogOpen, editId, form, setForm, fieldErrors, setFieldErrors, reposText, setReposText, confirmations, setConfirmations,
    openCreate, openEdit, closeDialog, handleSubmit, isSaving, saved, saveError,
  }
}
