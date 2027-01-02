import { defineConfig } from 'orval'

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
        // Each answer is in the log of who looked, so only somebody who opens it may ask (CUS-01/S41).
        operations: { openCustomerHealth: { query: { options: { gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } } } },
      },
    },
  },
})
