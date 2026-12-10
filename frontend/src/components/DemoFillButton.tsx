import { Wand2 } from 'lucide-react'
import type { FieldDef } from '../api/client'
import { DEMO_MODE, demoSample } from '../lib/demo'
import type { StageValues } from './StageFieldsInput'

/**
 * "Điền mẫu": fills the step's fields (and location) with sample data from
 * the coffee-export walk-through, so a demo needn't type a dozen documents.
 * Rendered only in demo mode, and only for steps that have a sample.
 */
export default function DemoFillButton({
  stage,
  fields,
  onFill,
}: {
  stage: string | null | undefined
  fields: FieldDef[]
  onFill: (values: StageValues, location: string) => void
}) {
  if (!DEMO_MODE || !stage) return null
  const sample = demoSample(stage, fields)
  if (!sample) return null
  return (
    <button
      type="button"
      onClick={() => onFill(sample.values, sample.location)}
      title="Điền dữ liệu mẫu cho các trường bên dưới (chỉ có ở chế độ demo)"
      className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-brand-300 dark:border-brand-500/40 px-2.5 py-1 text-xs font-medium text-brand-700 dark:text-brand-300 hover:bg-brand-50 dark:hover:bg-brand-500/10 flex-shrink-0"
    >
      <Wand2 className="w-3.5 h-3.5" /> Điền mẫu
    </button>
  )
}
