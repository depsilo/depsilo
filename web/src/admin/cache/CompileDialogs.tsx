import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { CompileCachePermissions, CreateCompileCacheCredentialRequest } from '@/lib/adminApi.types'

import type { CopiedValue } from './CompileSidePanels'
import './cache.css'

interface CreateCredentialDialogProps {
  open: boolean
  form: CreateCompileCacheCredentialRequest
  onFormChange: (update: (current: CreateCompileCacheCredentialRequest) => CreateCompileCacheCredentialRequest) => void
  valid: boolean
  pending: boolean
  canManage: boolean
  errorMessage: string | null
  onClose: () => void
  onSubmit: (event: FormEvent) => void
}

export function CreateCredentialDialog({ open, form, onFormChange, valid, pending, canManage, errorMessage, onClose, onSubmit }: CreateCredentialDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={true}>
        <DialogTitle className="pr-10">{t('compileCache.createCredential')}</DialogTitle>
        <form className="space-y-4" onSubmit={onSubmit}>
          <Field>
            <FieldLabel>{t('compileCache.credentialName')}</FieldLabel>
            <Input value={form.name} maxLength={128} autoComplete="off" required onChange={event => { const name = event.target.value; onFormChange(current => ({ ...current, name })) }} />
            {t('compileCache.credentialNameHint') && <FieldDescription>{t('compileCache.credentialNameHint')}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel>{t('compileCache.namespace')}</FieldLabel>
            <Input
              className="font-mono"
              value={form.namespace}
              maxLength={64}
              pattern="[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              required
              onChange={event => { const namespace = event.target.value.toLowerCase(); onFormChange(current => ({ ...current, namespace })) }}
            />
            {t('compileCache.namespaceHint') && <FieldDescription>{t('compileCache.namespaceHint')}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel>{t('compileCache.permissions')}</FieldLabel>
            <NativeSelect value={form.permissions} onChange={event => { const permissions = event.target.value as CompileCachePermissions; onFormChange(current => ({ ...current, permissions })) }}>
              <option value="readonly">{t('compileCache.readonly')}</option>
              <option value="readwrite">{t('compileCache.readwrite')}</option>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>{t('compileCache.validity')}</FieldLabel>
            <NativeSelect value={String(form.ttl_days)} onChange={event => { const ttl = Number(event.target.value); onFormChange(current => ({ ...current, ttl_days: ttl })) }}>
              <option value="7">{t('compileCache.days7')}</option>
              <option value="30">{t('compileCache.days30')}</option>
              <option value="90">{t('compileCache.days90')}</option>
              <option value="0">{t('compileCache.neverExpires')}</option>
            </NativeSelect>
          </Field>
          {errorMessage && <Notice tone="danger">{errorMessage}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={pending || undefined} disabled={!valid || pending || !canManage}>
              {t(pending ? 'compileCache.creating' : 'compileCache.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface ClientConfigDialogProps {
  configurations: { ccache: string; sccache: string } | null
  client: 'ccache' | 'sccache'
  onClientChange: (client: 'ccache' | 'sccache') => void
  copied: CopiedValue | null
  onCopy: (value: string, target: CopiedValue) => void
  onClose: () => void
}

/** The one-time client configurations of a new credential, cleared from memory on close. */
export function ClientConfigDialog({ configurations, client, onClientChange, copied, onCopy, onClose }: ClientConfigDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={configurations !== null} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }} modal>
      <DialogContent className="sm:max-w-[720px]" finalFocus={true}>
        <DialogTitle className="pr-10">{t('compileCache.credentialCreated')}</DialogTitle>
        <Notice tone="warning" title={t('compileCache.oneTimeTitle')}>{t('compileCache.oneTimeWarning')}</Notice>
        {configurations && (
          <Tabs value={client} onValueChange={value => onClientChange(value as typeof client)}>
            <TabsList aria-label={t('compileCache.client')}>
              <TabsTrigger value="ccache">ccache</TabsTrigger>
              <TabsTrigger value="sccache">sccache</TabsTrigger>
            </TabsList>
            {([
              { client: 'ccache', label: t('compileCache.remoteStorage'), value: configurations.ccache },
              { client: 'sccache', label: t('compileCache.sccacheConfig'), value: configurations.sccache },
            ] as const).map(item => {
              const target = `${item.client}-config` as CopiedValue
              const copyLabel = item.client === 'ccache' ? 'compileCache.copyCCacheConfig' : 'compileCache.copySCCacheConfig'
              return (
                <TabsContent key={item.client} value={item.client} className="space-y-2 pt-3">
                  <p className="text-[12px] leading-[18px] text-muted-foreground">{item.label}</p>
                  <code className="cw-code block font-mono">{item.value}</code>
                  <Button type="button" variant="outline" size="sm" aria-label={t(copyLabel)} onClick={() => onCopy(item.value, target)}>
                    <Icon name={copied === target ? 'check' : 'content_copy'} size="sm" />
                    {t(copied === target ? 'compileCache.copied' : copyLabel)}
                  </Button>
                </TabsContent>
              )
            })}
          </Tabs>
        )}
        <DialogFooter>
          <Button type="button" onClick={onClose}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
