import StatusMark from '@/components/StatusMark'

import { httpStatusMark } from './logsOutcome'
import './logs-workspace.css'

// The logs workspace's HTTP status cell. The outcome mark + word is the
// shared MarkWord (components/MarkWord.tsx); the result filter is the shared
// SegmentedFilter.

/** An HTTP status, right-aligned, with a mark and the tone colour from 400 up. */
export function HttpStatus({ code, blockedTitle, failedTitle }: { code: number; blockedTitle: string; failedTitle: string }) {
  if (!code) return <span className="lw-ph">—</span>
  const mark = httpStatusMark(code)
  if (!mark) return <span className="lw-status">{code}</span>
  return (
    <span className="lw-status" data-tone={mark} title={mark === 'blocked' ? blockedTitle : failedTitle}>
      <StatusMark kind={mark} />
      {code}
    </span>
  )
}
