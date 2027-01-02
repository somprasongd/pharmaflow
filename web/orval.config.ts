import { defineConfig } from 'orval'

// Each answer is in the log of who looked, so only somebody who opens it may ask, and nothing of it stays (CUS-01/S41, POS-07/S140).
const whoLooks = { query: { options: { gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } } }

export default defineConfig({
  api: {
    input: '../api/openapi.yaml',
    output: {
      target: './src/api/api.gen.ts',
      mode: 'tags', // one file per module, like the server
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      override: {
        query: { version: 5 },
        operations: { openCustomerHealth: whoLooks, getBillPrescription: whoLooks },
      },
    },
  },
})
