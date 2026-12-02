import { FormEvent, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import {
  adminApi,
  Anomaly,
  AnomalyResolution,
  AnomalySeverity,
  ANOMALY_TYPE_LABELS,
  MIN_RESOLUTION_REASON,
  RESOLUTION_LABELS,
  SEVERITY_LABELS,
} from '../api/client'
import { apiErrorMessage } from '../lib/apiError'
import Button from '../components/ui/Button'
import Modal from '../components/ui/Modal'
import { inputClass, labelClass } from '../components/ui/field'
import PageHeader from '../components/ui/PageHeader'
import Badge, { BadgeTone } from '../components/ui/Badge'
import EmptyState from '../components/ui/EmptyState'
import { cardClass } from '../components/ui/Card'
import { SkeletonCardList } from '../components/ui/Skeleton'

const SEVERITY_TONE: Record<AnomalySeverity, BadgeTone> = {
  CRITICAL: 'danger',
  HIGH: 'orange',
  MEDIUM: 'warning',
  LOW: 'info',
}

/**
 * Closing an alert: what kind of resolution, and why — in writing. The server
 * appends it to the lot's hash chain (it shows on /verify), so it can't be
 * quietly rewritten later, and whoever recorded the flagged event can't close it.
 */
function ResolveDialog({ anomaly, onClose, onDone }: { anomaly: Anomaly | null; onClose: () => void; onDone: () => void }) {
  const [resolution, setResolution] = useState<AnomalyResolution>('EXPLAINED')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const length = reason.trim().length

  const close = () => {
    setReason('')
    setError('')
    onClose()
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!anomaly) return
    setBusy(true)
    setError('')
    try {
      await adminApi.resolveAnomaly(anomaly.id, { resolution, reason: reason.trim() })
      setReason('')
      onDone()
    } catch (err) {
      setError(apiErrorMessage(err, 'Không đóng được cảnh báo này.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={!!anomaly} title="Đóng cảnh báo" onClose={close} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        {anomaly && <p className="text-sm text-slate-600 dark:text-slate-300">{anomaly.message}</p>}
        <div>
          <label htmlFor="resolution" className={labelClass}>
            Kết quả xử lý <span className="text-rose-500">*</span>
          </label>
          <select id="resolution" value={resolution} onChange={(e) => setResolution(e.target.value as AnomalyResolution)} className={inputClass}>
            {(Object.keys(RESOLUTION_LABELS) as AnomalyResolution[]).map((r) => (
              <option key={r} value={r}>
                {RESOLUTION_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="resolution-reason" className={labelClass}>
            Lý do <span className="text-rose-500">*</span>
          </label>
          <textarea
            id="resolution-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={4}
            maxLength={1000}
            required
            aria-describedby="resolution-reason-hint"
            className={`${inputClass} resize-none`}
          />
          <p id="resolution-reason-hint" className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Tối thiểu {MIN_RESOLUTION_REASON} ký tự ({length}/{MIN_RESOLUTION_REASON}). Lý do được ghi vào chuỗi băm của lô và không sửa được về sau;
            trang công khai chỉ hiện là cảnh báo đã được xử lý, không hiện lý do.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        )}
        <div className="flex gap-2 justify-end">
          <Button type="button" variant="ghost" onClick={close} disabled={busy}>
            Huỷ
          </Button>
          <Button type="submit" disabled={busy || length < MIN_RESOLUTION_REASON}>
            {busy ? 'Đang ghi...' : 'Đóng cảnh báo'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export default function AnomalyMonitor() {
  const [items, setItems] = useState<Anomaly[]>([])
  const [total, setTotal] = useState(0)
  const [filter, setFilter] = useState<'all' | 'unresolved' | 'resolved'>('unresolved')
  const [loading, setLoading] = useState(true)
  const [resolving, setResolving] = useState<Anomaly | null>(null)

  const load = () => {
    setLoading(true)
    adminApi
      .anomalies({ page: 1, pageSize: 50, resolved: filter === 'all' ? undefined : filter === 'resolved' })
      .then((res) => {
        setItems(res.items)
        setTotal(res.total)
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter])

  return (
    <div className="page-shell">
      <main className="page-container space-y-4">
        <PageHeader
          title="Giám sát bất thường hệ thống"
          subtitle="Bỏ khâu, trùng khâu, sai thứ tự — mọi bất thường phát hiện tự động đều xuất hiện tại đây."
          action={<span className="text-sm text-slate-400 dark:text-slate-500">{total} kết quả</span>}
        />

        <div className="flex rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 w-fit shadow-card dark:shadow-none">
          {(['unresolved', 'resolved', 'all'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`text-sm px-4 py-2 transition-colors ${filter === f ? 'bg-brand-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'}`}
            >
              {f === 'unresolved' ? 'Chưa xử lý' : f === 'resolved' ? 'Đã xử lý' : 'Tất cả'}
            </button>
          ))}
        </div>

        {loading && <SkeletonCardList rows={3} />}
        {!loading && items.length === 0 && (
          <EmptyState icon={<CheckCircle2 className="w-6 h-6" />} title="Không có bất thường nào ở bộ lọc này" />
        )}

        <div className="space-y-2">
          {items.map((a) => (
            <div key={a.id} className={cardClass()}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 mb-1.5">
                    <Badge tone={SEVERITY_TONE[a.severity]}>{SEVERITY_LABELS[a.severity]}</Badge>
                    <span className="text-xs text-slate-500 dark:text-slate-400">{ANOMALY_TYPE_LABELS[a.type]}</span>
                  </div>
                  <p className="text-sm text-slate-700 dark:text-slate-300">{a.message}</p>
                  <Link to={`/batch/${a.batchId}`} className="text-xs text-brand-600 dark:text-brand-400 hover:underline font-medium">
                    Xem lô hàng →
                  </Link>
                  <p className="text-xs text-slate-300 dark:text-slate-600 mt-1">
                    Phát hiện lúc {new Date(a.detectedAt).toLocaleString('vi-VN')}
                    {a.resolved && a.resolvedAt && (
                      <span> · Đã xử lý lúc {new Date(a.resolvedAt).toLocaleString('vi-VN')}</span>
                    )}
                  </p>
                  {a.resolved && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5">
                      {a.resolution ? (
                        <>
                          <span className="font-medium">{RESOLUTION_LABELS[a.resolution]}:</span> {a.resolutionReason}
                        </>
                      ) : (
                        <span className="italic text-slate-400">Đóng trước khi hệ thống bắt buộc ghi lý do.</span>
                      )}
                    </p>
                  )}
                </div>
                {!a.resolved && (
                  <button
                    type="button"
                    onClick={() => setResolving(a)}
                    className="text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-emerald-500/20 px-3 py-1.5 rounded-lg flex-shrink-0 transition-colors font-medium"
                  >
                    Đóng cảnh báo…
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </main>
      <ResolveDialog
        anomaly={resolving}
        onClose={() => setResolving(null)}
        onDone={() => {
          setResolving(null)
          load()
        }}
      />
    </div>
  )
}
