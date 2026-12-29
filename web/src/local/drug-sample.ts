import type { DrugSet, IngredientInSet, InteractionsInSet, PatientTopic, ProductDrugs } from '@/api/api.gen.schemas'

// For the tests. Every name, number and warning is made up, and none of them is about a drug that there is.

export const made = (id: number, more: Partial<IngredientInSet> = {}): IngredientInSet => ({ id, mergedIds: [], nameEn: `Sample ${id}`, nameTh: null, otherNames: [], isGroup: false, hasSources: true, ...more })
const product = (id: number, more: Partial<ProductDrugs> = {}): ProductDrugs => ({ id, ingredientsKnown: 'complete', ingredientIds: [1], area: 'systemic', isChecked: true, ...more })

const interaction = (code: string) => ({ code, severity: 'avoid', effectTh: `ผลสมมติ ${code}`, managementTh: `วิธีสมมติ ${code}`, isChecked: false })
const oral = { areasA: ['systemic'], areasB: ['systemic'], appliesTh: null, isNamedInSource: true }
/** 1 and 2 have two rules together, each with words of its own for them. 3 has only what is in no rule, and 5 nothing. */
export const interactions: InteractionsInSet = {
  rules: [
    { ...interaction('INT-90001'), cases: [{ pairs: [[1, 4], [2, 4]], ...oral }, { pairs: [[2, 1]], ...oral, areasB: ['systemic', 'local'], appliesTh: 'ชนิดกินสมมติ', severity: 'stop', managementTh: 'วิธีเฉพาะคู่สมมติ' }] },
    { ...interaction('INT-90002'), cases: [{ pairs: [[1, 2]], ...oral, isNamedInSource: false, effectTh: 'ผลเฉพาะคู่สมมติ' }] },
  ],
  gaps: [{ saidTh: 'ห้ามใช้กับยากลุ่มสมมติ', ingredientIds: [1, 3] }, { saidTh: 'ห้ามใช้กับยาสมมติอื่น', ingredientIds: [3] }],
}

const patient = (code: string, more: Partial<PatientTopic['warnings'][number]> = {}) => ({
  code, drugsTh: 'ยาสมมติ', severity: 'stop', messageTh: `ข้อความสมมติ ${code}`, adviceTh: 'คำแนะนำสมมติ', isChecked: false, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false,
  warnsAgainst: [{ ingredientId: 1, areas: ['systemic'], isNamedInSource: true }], ...more,
})
/** For who has the state, 1 has two warnings, and one of them is about another trimester. For a child 1 has two for two ages, 4 has one for where no product here works. */
export const patientTopics: PatientTopic[] = [
  { code: 'madeup_state', nameTh: 'ภาวะสมมติ', kind: 'state', notCoveredIngredientIds: [3], warnings: [patient('WRN-90011', { trimesters: [3] }), patient('WRN-90012', { isForFertile: true })] },
  { code: 'madeup_age', nameTh: 'อายุสมมติ', kind: 'age', notCoveredIngredientIds: [], warnings: [
    patient('WRN-90013', { maxAgeMonths: 24 }), patient('WRN-90014', { minAgeMonths: 24, maxAgeMonths: 144 }), patient('WRN-90015', { minAgeMonths: 780, warnsAgainst: [{ ingredientId: 4, areas: ['eye'], isNamedInSource: false }] }),
  ] },
]

/** 1 is warned against where 1 works, and not where 2 does. 3 has no drug, of 4 nobody knows, 5 has one that is not in the register, 6 has three and
 *  works nobody knows where, 7 has one without documents, 8 one that nothing is said of. Nothing is
 *  said of interactions and of patients: see interactions and patientTopics. */
export const drugSet = (more: Partial<DrugSet> = {}): DrugSet => ({
  shopId: 1, deviceId: 7, version: 'v1', centralVersion: 2, ...more,
  data: more.data === null ? null : {
    products: [
      product(1), product(2, { area: 'eye' }), product(3, { ingredientsKnown: 'none', ingredientIds: [], area: null }), product(4, { ingredientsKnown: 'unknown', ingredientIds: [], area: null }),
      product(5, { ingredientsKnown: 'partial', ingredientIds: [], isChecked: false }), product(6, { ingredientIds: [1, 2, 3], area: null }), product(7, { ingredientIds: [2] }), product(8, { ingredientIds: [4] }),
    ],
    ingredients: [made(1, { mergedIds: [91], nameEn: 'Madeupine A', nameTh: 'สมมติ ก', otherNames: ['Shamsalt'] }), made(2, { hasSources: false }), made(3), made(4)],
    allergyTopics: [{
      code: 'madeup_topic', nameTh: 'หัวข้อสมมติ', notCoveredIngredientIds: [3],
      warnings: [{ code: 'WRN-90001', drugsTh: 'ยาสมมติ', severity: 'avoid', messageTh: 'ข้อความสมมติ', adviceTh: 'คำแนะนำสมมติ', isChecked: false, warnsAgainst: [{ ingredientId: 1, areas: ['systemic', 'local'], isNamedInSource: true }] }],
    }],
    knowsGroupMembers: false,
    conditions: [{ code: 'madeup_disease', nameTh: 'โรคสมมติ', kind: 'disease' }, { code: 'madeup_gene', nameTh: 'ยีนสมมติ', kind: 'gene' }],
    interactions: { rules: [], gaps: [] },
    patientTopics: [],
    ...more.data,
  },
})
