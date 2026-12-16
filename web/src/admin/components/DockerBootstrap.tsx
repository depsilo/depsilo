import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError } from '@/admin/components/PanelState'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

const queryKey = ['admin', 'docker', 'bootstrap'] as const

/**
 * Docker Hub on this instance (Quick Start's client check, Docker selected): whether the
 * registry is active, waiting for a restart, custom, overridden or off, and
 * the one action that turns it on when config.toml is writable.
 */
export default function DockerBootstrap() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => (await adminApi.getDockerBootstrap({ signal })).data,
    refetchInterval: 5_000,
  })
  const enable = useMutation({
    mutationFn: async () => (await adminApi.enableDockerHub()).data,
    onSuccess: state => queryClient.setQueryData(queryKey, state),
  })
  const state = query.data

  return (
    <AdminPanel title={t('quickstart.verify.docker.title')} bodyClassName="grid gap-2" data-docker-bootstrap="">
      {query.isLoading && <p role="status" className="text-[13px] leading-5 text-muted-foreground">{t('quickstart.verify.docker.checking')}</p>}
      {query.isError && <PanelError className="p-0" message={getApiError(query.error).status === 403 ? t('common.permissionDenied') : t('quickstart.verify.docker.loadError')} onRetry={() => { void query.refetch() }} />}
      {state && <>
        {state.blocked_by_override ? (
          <Notice tone="warning">{t('quickstart.verify.docker.override')}</Notice>
        ) : state.pending_restart ? (
          <Notice tone="warning">{t('quickstart.verify.docker.restart')}</Notice>
        ) : state.docker_hub ? (
          <Notice tone="ok">{t('quickstart.verify.docker.active')}</Notice>
        ) : state.configured ? (
          <Notice tone="info">{t('quickstart.verify.docker.custom')}</Notice>
        ) : (
          <>
            <Notice
              tone="info"
              action={canWrite && state.config_writable && (
                <Button size="sm" disabled={enable.isPending} onClick={() => enable.mutate()}>
                  <Icon name="add" size="sm" />{t('quickstart.verify.docker.enable')}
                </Button>
              )}
            >
              {t('quickstart.verify.docker.disabled')}
            </Notice>
            {!state.config_writable && <Notice tone="warning">{t('quickstart.verify.docker.readOnly')}</Notice>}
            {!canWrite && <p className="text-[12px] leading-[18px] text-muted-foreground">{t('common.permissionDenied')}</p>}
          </>
        )}
        {enable.isError && <Notice tone="danger" variant="line">{t('quickstart.verify.docker.enableError')}</Notice>}
        {state.effective && state.docker_hub && (
          <p className="text-[12px] leading-[18px] text-muted-foreground">{t('quickstart.verify.docker.scope')}</p>
        )}
      </>}
    </AdminPanel>
  )
}
