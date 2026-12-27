import type { DrugSet, IngredientInSet, ProductDrugs } from '@/api/api.gen.schemas'

// For the tests. Every name, number and warning is made up, and none of them is about a drug that there is.

export const made = (id: number, more: Partial<IngredientInSet> = {}): IngredientInSet => ({ id, mergedIds: [], nameEn: `Sample ${id}`, nameTh: null, otherNames: [], isGroup: false, hasSources: true, ...more })
const product = (id: number, more: Partial<ProductDrugs> = {}): ProductDrugs => ({ id, ingredientsKnown: 'complete', ingredientIds: [1], area: 'systemic', isChecked: true, ...more })

/** 1 is warned against where 1 works, and not where 2 does. 3 has no drug, of 4 nobody knows, 5 has one that is not in the register, 6 has three and
 *  works nobody knows where, 7 has one without documents, 8 one that nothing is said of. */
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
    ...more.data,
  },
})
