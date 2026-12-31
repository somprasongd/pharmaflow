import type { DrugLabel, LabelSet, LabelsOfProduct } from '@/api/api.gen.schemas'

// For the tests. Every code and word is made up, and none of them is about a drug that there is.

export const someLabel = (code: string, more: Partial<DrugLabel> = {}): DrugLabel => ({
  code, release: 2, isChecked: false, name: `ฉลากสมมติ ${code}`, audience: 'any', minAgeMonths: null, maxAgeMonths: 144, doseSource: 'document', hasUnsourced: false, note: null, lines: [{ field: 'used_for', text: 'ข้อความสมมติ' }, { field: 'warning', text: 'คำเตือนสมมติ' }], hasDose: false,
  usedFor: 'ข้อความสมมติ', howToUse: null, warnings: null, notice: null, sources: [{ kind: 'made_up', title: 'เอกสารสมมติ', url: 'made-up', section: null }], ...more,
})
export const ofProduct = (id: number, labels: string[] = [], toChoose: string[] = [], more: Partial<LabelsOfProduct> = {}): LabelsOfProduct => ({ id, labelKey: `k${id}`, labels, toChoose, noneBecause: labels.length ? null : 'no_label', chosen: [], isToChooseAgain: false, ...more })
/** The last text is of no product. */
export const labelSet = (more: Partial<LabelSet> = {}): LabelSet => ({
  shopId: 1, deviceId: 7, textsVersion: 't1', texts: [1, 2, 3, 4].map((n) => someLabel(`LBL-9000${n}`)),
  productsVersion: 'p1', products: [ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003']), ofProduct(2)], toTick: { phrases: [], warnings: [] }, ...more,
})
