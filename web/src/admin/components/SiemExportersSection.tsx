import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { TableContainer, Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table'
import { Field, FieldLabel } from '@/components/ui/field'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import Icon from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { AdminGrid } from '@/admin/components/AdminGrid'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'

import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'
import type { AuditExporter, AuditExporterKind } from '@/lib/adminApi.types'

import '@/admin/pages/logs-workspace.css'
import { MarkWord } from './MarkWord'

// SiemExportersSection routes the durable audit stream to external collectors.
// It is deliberately plain: name, format, endpoint, optional token, and an
// event filter; delivery state (lag, last error) stays visible next to each
// collector so a broken feed cannot fail silently. The collectors are one
// flush panel; a side panel sums the delivery state and explains the filter.

export default function SiemExportersSection() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const [form, setForm] = useState<{ name: string; kind: AuditExporterKind; url: string; token: string; events: string }>({
    name: '',
    kind: 'ndjson',
    url: '',
    token: '',
    events: '*',
  })
  const [error, setError] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<AuditExporter | null>(null)

  const query = useQuery({
    queryKey: ['admin', 'audit', 'exporters'],
    queryFn: ({ signal }) => adminApi.listAuditExporters({ signal }),
    retry: false,
  })
  const data = query.data?.data
  const exporters = data?.items ?? []

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'audit', 'exporters'] })
  }
  function fail(err: unknown) {
    setNotice('')
    setError(getApiError(err).message)
  }

  const createMutation = useMutation({
    mutationFn: () => adminApi.createAuditExporter({
      name: form.name.trim(),
      kind: form.kind,
      url: form.url.trim(),
      token: form.token,
      events: form.events.trim() || '*',
    }),
    onSuccess: () => {
      setForm({ name: '', kind: 'ndjson', url: '', token: '', events: '*' })
      setError('')
      setNotice(t('siem.created'))
      setCreateOpen(false)
      invalidate()
    },
    onError: fail,
  })
  const toggleMutation = useMutation({
    mutationFn: (exporter: AuditExporter) => adminApi.updateAuditExporter(exporter.id, { enabled: !exporter.enabled }),
    onSuccess: () => {
      setError('')
      invalidate()
    },
    onError: fail,
  })
  const testMutation = useMutation({
    mutationFn: (id: number) => adminApi.testAuditExporter(id),
    onSuccess: (_result, id) => {
      setError('')
      const exporter = exporters.find(item => item.id === id)
      setNotice(t('siem.testDelivered', { name: exporter?.name ?? '' }))
      invalidate()
    },
    onError: fail,
  })
  const deleteMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteAuditExporter(id),
    onSuccess: () => {
      setDeleteTarget(null)
      setError('')
      setNotice('')
      invalidate()
    },
    onError: fail,
  })

  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
  const enabledCount = exporters.filter(exporter => exporter.enabled).length
  const totalLag = exporters.reduce((sum, exporter) => sum + exporter.lag, 0)

  function closeCreate(open: boolean) {
    if (createMutation.isPending) return
    setCreateOpen(open)
    if (!open) setForm(value => ({ ...value, token: '' }))
  }

  let body
  if (query.isPending) {
    body = <PanelLoading rows={3} head />
  } else if (query.isError && !data) {
    body = <PanelError message={getApiError(query.error).message} onRetry={() => { void query.refetch() }} />
  } else if (exporters.length === 0) {
    body = <PanelEmpty icon="upload_file" title={t('siem.empty')} hint={t('siem.description')} />
  } else {
    body = (
      <TableContainer label={t('siem.table')} minWidth={980}>
        <Table className="lw-table">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('siem.name')}</TableHead>
              <TableHead scope="col">{t('siem.url')}</TableHead>
              <TableHead scope="col">{t('siem.kind')}</TableHead>
              <TableHead scope="col">{t('siem.status')}</TableHead>
              <TableHead scope="col">{t('siem.events')}</TableHead>
              <TableHead scope="col" numeric>{t('siem.delivered')}</TableHead>
              <TableHead scope="col" numeric>{t('siem.lag')}</TableHead>
              <TableHead scope="col">{t('siem.lastDelivery')}</TableHead>
              {canWrite && <TableHead scope="col" className="text-right">{t('siem.actions')}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {exporters.map(exporter => (
              <TableRow key={exporter.id} data-siem-exporter={exporter.id}>
                <TableCell rowHeader className="max-w-[200px]"><span className="lw-name lw-truncate" title={exporter.name}>{exporter.name}</span></TableCell>
                <TableCell className="max-w-[260px]"><span className="lw-mono lw-truncate" title={exporter.url}>{exporter.url}</span></TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5">
                    {exporter.kind === 'splunk_hec' ? 'Splunk HEC' : 'NDJSON'}
                    {exporter.token_set && <span className="lw-ph inline-flex" title={t('siem.token')}><Icon name="key" size="sm" /></span>}
                  </span>
                </TableCell>
                <TableCell>
                  <MarkWord kind={exporter.enabled ? 'ok' : 'standby'}>
                    {exporter.enabled ? t('siem.enabled') : t('siem.disabled')}
                  </MarkWord>
                </TableCell>
                <TableCell className="max-w-[200px]"><span className="lw-mono lw-truncate" title={exporter.events}>{exporter.events}</span></TableCell>
                <TableCell numeric>{formatCount(exporter.delivered_count, locale)}</TableCell>
                <TableCell numeric><span className={exporter.lag > 0 ? 'lw-slow' : 'lw-ph'}>{formatCount(exporter.lag, locale)}</span></TableCell>
                <TableCell className="max-w-[260px]">
                  {exporter.last_error ? (
                    <span className="lw-error max-w-[260px]" title={exporter.last_error}>
                      <StatusMark kind="failed" />
                      <span className="lw-truncate">{exporter.last_error}</span>
                    </span>
                  ) : (
                    <span className="lw-time">
                      {exporter.last_success_at ? formatTime(exporter.last_success_at, 'auto') : <span className="lw-ph">{t('siem.never')}</span>}
                    </span>
                  )}
                </TableCell>
                {canWrite && (
                  <TableCell className="text-right">
                    <div className="inline-flex justify-end gap-1.5">
                      <Button variant="outline" size="xs" onClick={() => testMutation.mutate(exporter.id)} disabled={testMutation.isPending}>
                        {t('siem.test')}
                      </Button>
                      <Button variant="outline" size="xs" onClick={() => toggleMutation.mutate(exporter)} disabled={toggleMutation.isPending}>
                        {exporter.enabled ? t('siem.disable') : t('siem.enable')}
                      </Button>
                      <Button variant="outline" size="xs" onClick={() => { deleteMutation.reset(); setDeleteTarget(exporter) }}>
                        <Icon name="delete" size="sm" />
                        {t('delete')}
                      </Button>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    )
  }

  return (
    <section data-siem-exporters>
      <AdminGrid layout="main-side">
        <AdminPanel
          title={t('siem.title')}
          chip={data ? <PanelChip>{formatCount(exporters.length, locale)}</PanelChip> : undefined}
          action={canWrite ? (
            <Button variant="outline" size="xs" onClick={() => { setError(''); setCreateOpen(true) }}>
              <Icon name="add" size="sm" />{t('siem.configure')}
            </Button>
          ) : undefined}
          flush
          data-grid-align="start"
        >
          {(error && !createOpen) || notice || (query.isRefetchError && data) ? (
            <div className="space-y-2 px-3 pt-2 pb-2">
              {error && !createOpen && <Notice tone="danger">{error}</Notice>}
              {notice && <Notice tone="ok" role="status">{notice}</Notice>}
              {query.isRefetchError && data && <StaleDataNotice onRefresh={() => { void query.refetch() }} />}
            </div>
          ) : null}
          {body}
        </AdminPanel>
        <AdminPanel title={t('siem.summary')} data-grid-align="start" bodyClassName="space-y-3">
          <KeyValueList
            aria-label={t('siem.summary')}
            items={[
              { id: 'head', label: t('siem.auditHead'), value: data ? `#${formatCount(data.audit_head, locale)}` : '—' },
              { id: 'enabled', label: t('siem.enabledCount'), value: data ? `${formatCount(enabledCount, locale)} / ${formatCount(exporters.length, locale)}` : '—' },
              { id: 'lag', label: t('siem.lag'), value: data ? <span className={totalLag > 0 ? 'lw-slow' : undefined}>{formatCount(totalLag, locale)}</span> : '—' },
            ]}
          />
          <p className="text-[12px] leading-[18px] text-foreground-2">{t('siem.description')}</p>
          <p className="text-[12px] leading-[18px] text-muted-foreground">{t('siem.filterHint')}</p>
        </AdminPanel>
      </AdminGrid>

      {canWrite && (
        <Dialog open={createOpen} onOpenChange={closeCreate}>
          <DialogContent className="sm:max-w-[560px]" closeDisabled={createMutation.isPending}>
            <DialogTitle>{t('siem.configure')}</DialogTitle>
            {error && <Notice tone="danger">{error}</Notice>}
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel>{t('siem.name')}</FieldLabel>
                <Input value={form.name} onChange={event => setForm(value => ({ ...value, name: event.target.value }))} placeholder={t('siem.namePlaceholder')} />
              </Field>
              <Field>
                <FieldLabel>{t('siem.kind')}</FieldLabel>
                <NativeSelect value={form.kind} onChange={event => setForm(value => ({ ...value, kind: event.target.value as AuditExporterKind }))}>
                  <option value="ndjson">{t('siem.kindNdjson')}</option>
                  <option value="splunk_hec">{t('siem.kindSplunk')}</option>
                </NativeSelect>
              </Field>
              <Field className="sm:col-span-2">
                <FieldLabel>{t('siem.url')}</FieldLabel>
                <Input
                  value={form.url}
                  onChange={event => setForm(value => ({ ...value, url: event.target.value }))}
                  placeholder={form.kind === 'splunk_hec' ? t('siem.urlSplunkPlaceholder') : t('siem.urlPlaceholder')}
                />
              </Field>
              <Field>
                <FieldLabel>{t('siem.token')}</FieldLabel>
                <Input type="password" autoComplete="new-password" value={form.token} onChange={event => setForm(value => ({ ...value, token: event.target.value }))} placeholder={t('siem.tokenOptional')} />
              </Field>
              <Field>
                <FieldLabel>{t('siem.events')}</FieldLabel>
                <Input value={form.events} onChange={event => setForm(value => ({ ...value, events: event.target.value }))} placeholder="*" />
              </Field>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => closeCreate(false)} disabled={createMutation.isPending}>{t('cancel')}</Button>
              <Button
                onClick={() => createMutation.mutate()}
                disabled={createMutation.isPending || form.name.trim() === '' || form.url.trim() === ''}
              >
                <Icon name="add" size="sm" />
                {createMutation.isPending ? t('siem.creating') : t('siem.create')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('siem.deleteTitle')}
        description={t('siem.deleteDescription', { name: deleteTarget?.name ?? '' })}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('loading')}
        pending={deleteMutation.isPending}
        errorMessage={deleteMutation.isError ? getApiError(deleteMutation.error).message : null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget.id)
        }}
      />
    </section>
  )
}
