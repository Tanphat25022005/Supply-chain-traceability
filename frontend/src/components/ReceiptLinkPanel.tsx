import { useCallback, useEffect, useState } from 'react'
import { Mail, Ship } from 'lucide-react'
import { receiptApi, ReceiptLinkView } from '../api/client'
import { formatDateTime } from '../domain/catalog'
import { apiErrorMessage } from '../lib/apiError'
import Badge, { BadgeTone } from './ui/Badge'
import Button from './ui/Button'
import { cardClass } from './ui/Card'
import { inputClass, labelClass } from './ui/field'

const STATUS: Record<ReceiptLinkView['status'], { label: string; tone: BadgeTone }> = {
  OPEN: { label: 'Đang chờ bên mua', tone: 'info' },
  USED: { label: 'Đã xác nhận', tone: 'success' },
  REVOKED: { label: 'Đã thu hồi', tone: 'neutral' },
  EXPIRED: { label: 'Hết hạn', tone: 'warning' },
}

/**
 * After export: the server emails the foreign buyer a single-use, time-limited
 * link. They open it (no account), weigh what arrived and confirm — the last
 * step of the chain, attributed to them on the ledger. The exporter never sees
 * the link, only the masked address it went to: otherwise it could confirm
 * its own shipment.
 */
export default function ReceiptLinkPanel({ batchId, importerName }: { batchId: string; importerName?: string }) {
  const [name, setName] = useState(importerName ?? '')
  const [email, setEmail] = useState('')
  const [days, setDays] = useState(60)
  const [links, setLinks] = useState<ReceiptLinkView[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(() => {
    receiptApi
      .listLinks(batchId)
      .then(setLinks)
      .catch(() => setLinks([]))
  }, [batchId])

  useEffect(() => {
    load()
  }, [load])

  const run = async (action: () => Promise<ReceiptLinkView>, done: (r: ReceiptLinkView) => string, fallback: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const r = await action()
      setNotice(done(r))
      load()
    } catch (err) {
      setError(apiErrorMessage(err, fallback))
    } finally {
      setBusy(false)
    }
  }

  const send = () =>
    run(
      () => receiptApi.sendLink(batchId, { importerName: name.trim(), email: email.trim(), days }),
      (r) => {
        setEmail('')
        return `Đã gửi link tới ${r.sentTo}.`
      },
      'Không gửi được link.',
    )

  const open = links.find((l) => l.status === 'OPEN' || l.status === 'EXPIRED')
  const confirmed = links.some((l) => l.status === 'USED')

  return (
    <section className={cardClass({ className: 'space-y-3' })}>
      <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
        <Ship className="w-4 h-4 text-brand-500" /> Bên nhập khẩu xác nhận nhận hàng
      </h2>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Hệ thống gửi link thẳng tới email của bên mua; bạn không xem được link. Bên mua không cần tài khoản: mở link, nhập khối lượng nhận được và tình
        trạng hàng — đó là khâu cuối của chuỗi. Link chỉ dùng được một lần.
      </p>

      {!confirmed && !open && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <div className="sm:col-span-3">
              <label htmlFor="importer" className={labelClass}>
                Tên người nhập khẩu <span className="text-rose-500">*</span>
              </label>
              <input id="importer" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className={inputClass} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="importer-email" className={labelClass}>
                Email bên mua <span className="text-rose-500">*</span>
              </label>
              <input
                id="importer-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={254}
                placeholder="receiving@buyer.com"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="link-days" className={labelClass}>
                Hiệu lực (ngày)
              </label>
              <input id="link-days" type="number" min={1} max={90} value={days} onChange={(e) => setDays(Number(e.target.value))} className={inputClass} />
            </div>
          </div>
          <Button type="button" size="sm" disabled={busy || !name.trim() || !email.trim()} onClick={send}>
            <Mail className="w-4 h-4" /> {busy ? 'Đang gửi...' : 'Gửi link cho bên mua'}
          </Button>
        </>
      )}

      {open && (
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => receiptApi.resendLink(batchId, open.id, days), (r) => `Đã gửi lại link mới tới ${r.sentTo}; link cũ không dùng được nữa.`, 'Không gửi lại được link.')}
          >
            Gửi lại link
          </Button>
          {open.status === 'OPEN' && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => run(() => receiptApi.revokeLink(batchId, open.id), () => 'Đã thu hồi link.', 'Không thu hồi được link.')}
            >
              Thu hồi
            </Button>
          )}
        </div>
      )}

      {notice && (
        <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-600">
          {error}
        </p>
      )}

      {links.length > 0 && (
        <ul className="divide-y divide-slate-100 dark:divide-slate-700/60 text-xs">
          {links.map((l) => (
            <li key={l.id} className="py-1.5 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-slate-600 dark:text-slate-300 font-mono">{l.sentTo}</span>
              <span className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
                {l.status === 'USED' && l.usedAt ? `xác nhận ${formatDateTime(l.usedAt)}` : `hết hạn ${formatDateTime(l.expiresAt)}`}
                <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
