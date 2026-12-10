import type { FieldDef } from '../api/client'
import type { StageValues } from '../components/StageFieldsInput'

/**
 * Demo helpers: one-click logins and sample form data. On for the dev server
 * or a build made with VITE_DEMO_LOGIN=true (the hosted defense demo); a real
 * deployment builds without it, so none of this ships.
 */
export const DEMO_MODE = import.meta.env.DEV || import.meta.env.VITE_DEMO_LOGIN === 'true'

/** Plausible values for the coffee-export walk-through (Arabica, Cầu Đất → Hamburg), per stage. */
const SAMPLES: Record<string, { location: string; values: StageValues }> = {
  HARVEST: {
    location: 'Cầu Đất, Đà Lạt, Lâm Đồng',
    values: { variety: 'ARABICA', cultivar: 'Catimor', cultivation: '4C', ripeRate: '92' },
  },
  COLLECTION: {
    location: 'Xuân Trường, Đà Lạt',
    values: { collectionPoint: 'Đại lý thu mua Xuân Trường, Đà Lạt', moisture: '62', purchasePrice: '26000' },
  },
  PROCESSING: {
    location: 'Xưởng chế biến Cầu Đất',
    values: { method: 'WET', moisture: '12', fermentationHours: '36' },
  },
  WAREHOUSING: {
    location: 'Kho ngoại quan Cầu Đất, Đà Lạt',
    values: { warehouseName: 'Kho ngoại quan Cầu Đất', storageLocation: 'Dãy B-04', moisture: '12' },
  },
  QUALITY_CHECK: {
    location: 'Trung tâm kiểm định Lâm Đồng',
    values: {
      result: 'PASS',
      grade: 'G1',
      screenSize: 'S16',
      moisture: '12',
      defectRate: '3',
      foreignMatter: '0.3',
      standard: 'TCVN 4193:2014',
      certificateNo: 'KĐ-2026-2001',
    },
  },
  CONTAINER_STUFFING: {
    location: 'Cảng Cát Lái, TP.HCM',
    values: { containerNo: 'MSKU7654321', sealNo: 'VN-779001', bagCount: '10' },
  },
  EXPORT: {
    location: 'Cảng Cát Lái, TP.HCM',
    values: {
      customsDeclarationNo: '305987654321',
      containerNo: 'MSKU7654321',
      sealNo: 'VN-779001',
      billOfLading: 'MAEU-2612-60001',
      phytoCertNo: 'KDTV-2026-12001',
      certificateOfOrigin: 'VN-DE-26-0050001',
      coForm: 'EUR1',
      icoMark: '145/0123/0457',
      portOfLoading: 'Cát Lái, TP.HCM',
      portOfDischarge: 'Hamburg, Đức',
      importerName: 'Hamburg Coffee Imports GmbH',
    },
  },
}

/** Sample values for `stage`, kept to the form's own fields (and, for a select, to its options). */
export function demoSample(stage: string, fields: FieldDef[]): { location: string; values: StageValues } | null {
  const sample = SAMPLES[stage]
  if (!sample) return null
  const values: StageValues = {}
  for (const f of fields) {
    const v = sample.values[f.key]
    if (v === undefined) continue
    if (f.type === 'select' && !f.options?.some((o) => o.value === v)) continue
    values[f.key] = v
  }
  return { location: sample.location, values }
}
